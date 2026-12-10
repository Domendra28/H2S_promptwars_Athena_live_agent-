"""Function tools for Athena Vision Live (GCP assistant, learning, and resource links)."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

import httpx
from google.adk.tools import ToolContext

_GCP_CATALOG: dict[str, dict[str, str]] = {
    "cloud run": {
        "service": "Cloud Run",
        "summary": (
            "Fully managed serverless platform for running stateless or "
            "WebSocket containers with scale-to-zero."
        ),
        "docs_url": "https://cloud.google.com/run/docs",
        "pricing_url": "https://cloud.google.com/run/pricing",
        "gcloud_hint": "gcloud run services list --platform=managed",
    },
    "bigquery": {
        "service": "BigQuery",
        "summary": (
            "Serverless, petabyte-scale enterprise data warehouse with "
            "built-in ML and BI Engine."
        ),
        "docs_url": "https://cloud.google.com/bigquery/docs",
        "pricing_url": "https://cloud.google.com/bigquery/pricing",
        "gcloud_hint": "bq ls",
    },
    "gke": {
        "service": "Google Kubernetes Engine (GKE)",
        "summary": (
            "Managed Kubernetes service supporting Autopilot (serverless "
            "nodes) and Standard clusters."
        ),
        "docs_url": "https://cloud.google.com/kubernetes-engine/docs",
        "pricing_url": "https://cloud.google.com/kubernetes-engine/pricing",
        "gcloud_hint": "gcloud container clusters list",
    },
    "kubernetes": {
        "service": "Google Kubernetes Engine (GKE)",
        "summary": (
            "Managed Kubernetes service supporting Autopilot and Standard clusters."
        ),
        "docs_url": "https://cloud.google.com/kubernetes-engine/docs",
        "pricing_url": "https://cloud.google.com/kubernetes-engine/pricing",
        "gcloud_hint": "gcloud container clusters list",
    },
    "cloud storage": {
        "service": "Cloud Storage",
        "summary": (
            "Unified object storage with Standard, Nearline, Coldline, and "
            "Archive classes."
        ),
        "docs_url": "https://cloud.google.com/storage/docs",
        "pricing_url": "https://cloud.google.com/storage/pricing",
        "gcloud_hint": "gcloud storage buckets list",
    },
    "vertex ai": {
        "service": "Vertex AI",
        "summary": (
            "Unified Google Cloud AI platform for Gemini models, Agent "
            "Engine, tuning, and MLOps."
        ),
        "docs_url": "https://cloud.google.com/vertex-ai/docs",
        "pricing_url": "https://cloud.google.com/vertex-ai/pricing",
        "gcloud_hint": "gcloud ai models list --region=us-central1",
    },
    "compute engine": {
        "service": "Compute Engine",
        "summary": (
            "Configurable virtual machines running on Google's global "
            "infrastructure."
        ),
        "docs_url": "https://cloud.google.com/compute/docs",
        "pricing_url": "https://cloud.google.com/compute/pricing",
        "gcloud_hint": "gcloud compute instances list",
    },
    "iam": {
        "service": "Cloud IAM",
        "summary": (
            "Fine-grained identity and access management for Google Cloud resources."
        ),
        "docs_url": "https://cloud.google.com/iam/docs",
        "pricing_url": "https://cloud.google.com/iam/pricing",
        "gcloud_hint": "gcloud projects get-iam-policy PROJECT_ID",
    },
    "firestore": {
        "service": "Cloud Firestore",
        "summary": (
            "Serverless NoSQL document database with real-time sync and "
            "strong consistency."
        ),
        "docs_url": "https://cloud.google.com/firestore/docs",
        "pricing_url": "https://cloud.google.com/firestore/pricing",
        "gcloud_hint": "gcloud firestore databases list",
    },
    "cloud sql": {
        "service": "Cloud SQL",
        "summary": (
            "Fully managed relational database service for PostgreSQL, MySQL, "
            "and SQL Server."
        ),
        "docs_url": "https://cloud.google.com/sql/docs",
        "pricing_url": "https://cloud.google.com/sql/pricing",
        "gcloud_hint": "gcloud sql instances list",
    },
}

_GCP_STATUS_URL = "https://status.cloud.google.com/"
_GCP_INCIDENTS_JSON = "https://status.cloud.google.com/incidents.json"
_GCP_PRICING_CALCULATOR = "https://cloud.google.com/products/calculator"

_LEARNING_GUIDANCE: dict[str, str] = {
    "explain": (
        "Give a clear, intuitive explanation at the requested difficulty, "
        "then ask one brief check-for-understanding question."
    ),
    "breakdown": (
        "Break the topic into 3-4 small building blocks in plain spoken "
        "language without overwhelming jargon."
    ),
    "quiz": (
        "Ask ONE focused quiz question on the topic and wait for the user's "
        "spoken answer before revealing the answer."
    ),
    "check_answer": (
        "Evaluate the user's answer encouragingly, highlight what was right, "
        "gently correct any gap, and offer the next step."
    ),
    "grade": (
        "Evaluate the user's answer encouragingly, highlight what was right, "
        "gently correct any gap, and offer the next step."
    ),
    "progress": (
        "Summarize the user's session learning progress clearly and suggest "
        "a natural next topic or review quiz."
    ),
}


def _fetch_live_gcp_incidents(limit: int = 3) -> list[dict[str, str]] | None:
    """Fetch recent public GCP service health incidents with a short timeout."""
    try:
        response = httpx.get(_GCP_INCIDENTS_JSON, timeout=2.5)
        response.raise_for_status()
        incidents = response.json()
    except (httpx.HTTPError, ValueError):
        return None

    if not isinstance(incidents, list):
        return None

    return [
        {
            "service": str(item.get("service_name", "Google Cloud")),
            "severity": str(item.get("severity", "unknown")),
            "summary": str(item.get("external_desc", "")),
            "begin": str(item.get("begin", "")),
            "end": str(item.get("end", "ongoing")),
        }
        for item in incidents[:limit]
        if isinstance(item, dict)
    ]


def _match_gcp_service(query_lower: str) -> dict[str, str] | None:
    """Return the first matching GCP catalog entry for a lowercase query."""
    for key, entry in _GCP_CATALOG.items():
        if key in query_lower:
            return entry
    return None


def _attach_status_fields(result: dict[str, Any]) -> None:
    """Populate live GCP incident fields or an offline fallback note."""
    live_incidents = _fetch_live_gcp_incidents()
    if live_incidents is not None:
        result["live_status_checked"] = True
        result["recent_incidents"] = live_incidents
        return

    result["live_status_checked"] = False
    result["status_note"] = (
        "Live status feed could not be reached right now; check "
        "https://status.cloud.google.com/ directly."
    )


def _attach_account_fields(
    result: dict[str, Any],
    matched_entry: dict[str, str] | None,
) -> None:
    """Populate non-fabricated CLI guidance for account-specific GCP queries."""
    result["account_access"] = "unavailable_in_sandbox"
    result["account_note"] = (
        "No live GCP project credentials are connected in this session. "
        "Run the suggested gcloud CLI command locally or check the Google "
        "Cloud Console."
    )
    result["suggested_command"] = (
        matched_entry["gcloud_hint"]
        if matched_entry
        else "gcloud config list && gcloud projects list"
    )


def gcp_assistant(query: str, topic: str = "general") -> dict[str, Any]:
    """Look up GCP documentation, pricing, service status, or CLI guidance.

    Args:
        query: User GCP question or service name (e.g. 'Cloud Run pricing').
        topic: Hint ('docs', 'pricing', 'status', 'account', or 'general').
    """
    q_lower = (query or "").strip().lower()
    topic_norm = (topic or "general").strip().lower()
    matched = _match_gcp_service(q_lower)

    result: dict[str, Any] = {
        "query": query,
        "topic": topic_norm,
        "service": matched["service"] if matched else "Google Cloud Platform",
        "summary": (
            matched["summary"]
            if matched
            else "Google Cloud Platform services, documentation, pricing, and operations."
        ),
        "reference_urls": {
            "docs": matched["docs_url"] if matched else "https://cloud.google.com/docs",
            "pricing": matched["pricing_url"] if matched else _GCP_PRICING_CALCULATOR,
            "status": _GCP_STATUS_URL,
        },
    }

    if topic_norm == "status" or any(
        kw in q_lower for kw in ("status", "outage", "incident", "health", "down")
    ):
        _attach_status_fields(result)

    if topic_norm == "account" or any(
        kw in q_lower for kw in ("my project", "my billing", "quota", "account", "invoice")
    ):
        _attach_account_fields(result, matched)

    return result


def _update_learning_progress(
    tool_context: ToolContext | None,
    mode_norm: str,
    topic_clean: str,
) -> dict[str, Any]:
    """Read, update, and persist per-session learning progress in ADK state."""
    progress: dict[str, Any] = {
        "topics_studied": [],
        "quizzes_started": 0,
        "answers_checked": 0,
        "last_topic": topic_clean,
    }
    if tool_context is None:
        return progress

    stored = tool_context.state.get("learning_progress")
    if isinstance(stored, dict):
        progress = {
            "topics_studied": list(stored.get("topics_studied", [])),
            "quizzes_started": int(stored.get("quizzes_started", 0)),
            "answers_checked": int(stored.get("answers_checked", 0)),
            "last_topic": stored.get("last_topic", topic_clean),
        }

    if topic_clean and topic_clean not in progress["topics_studied"]:
        progress["topics_studied"].append(topic_clean)
    progress["last_topic"] = topic_clean

    if mode_norm == "quiz":
        progress["quizzes_started"] += 1
    elif mode_norm in ("check_answer", "grade"):
        progress["answers_checked"] += 1

    tool_context.state["learning_progress"] = progress
    return progress


def learning_assistant(
    mode: str,
    topic: str,
    user_answer: str = "",
    difficulty: str = "intermediate",
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Assist with studying, quizzing, breakdowns, and learning progress tracking.

    Args:
        mode: One of 'explain', 'breakdown', 'quiz', 'check_answer', 'progress'.
        topic: Subject or concept being studied (e.g. 'Kubernetes pods').
        user_answer: Optional user answer when mode is 'check_answer'.
        difficulty: Target depth ('beginner', 'intermediate', or 'advanced').
    """
    mode_norm = (mode or "explain").strip().lower()
    topic_clean = (topic or "general topic").strip()
    diff_norm = (difficulty or "intermediate").strip().lower()
    progress = _update_learning_progress(tool_context, mode_norm, topic_clean)

    return {
        "status": "ok",
        "mode": mode_norm,
        "topic": topic_clean,
        "difficulty": diff_norm,
        "user_answer": user_answer.strip() if user_answer else "",
        "teaching_guidance": _LEARNING_GUIDANCE.get(
            mode_norm, _LEARNING_GUIDANCE["explain"]
        ),
        "progress": progress,
    }


def send_resource_link(
    title: str,
    url: str,
    description: str = "",
    category: str = "reference",
) -> dict[str, Any]:
    """Send a clickable URL or documentation link to the Visual Canvas and chat.

    Args:
        title: Short human-readable title for the link card.
        url: Full http:// or https:// URL to display as a clickable link.
        description: Brief one-line summary of why this resource is useful.
        category: Label such as 'docs', 'pricing', 'status', or 'learning'.
    """
    clean_url = (url or "").strip()
    parsed = urlparse(clean_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return {
            "status": "error",
            "message": "Invalid URL: only http:// and https:// URLs are allowed.",
        }

    return {
        "status": "sent",
        "title": (title or clean_url).strip(),
        "url": clean_url,
        "description": (description or "").strip(),
        "category": (category or "reference").strip().lower(),
    }
