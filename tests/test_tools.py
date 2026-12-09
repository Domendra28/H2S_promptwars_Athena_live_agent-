"""Offline unit tests for Athena multipurpose tools."""

from __future__ import annotations

from types import SimpleNamespace

from backend.agent import root_agent
from backend.tools import gcp_assistant, learning_assistant, send_resource_link


def test_agent_registers_multipurpose_tools():
    tool_names = [getattr(t, "__name__", getattr(t, "name", "")) for t in root_agent.tools]
    assert "gcp_assistant" in tool_names
    assert "learning_assistant" in tool_names
    assert "send_resource_link" in tool_names


def test_gcp_assistant_returns_service_docs_and_pricing():
    res = gcp_assistant("Cloud Run pricing and concurrency", topic="pricing")
    assert res["service"] == "Cloud Run"
    assert res["reference_urls"]["docs"] == "https://cloud.google.com/run/docs"
    assert res["reference_urls"]["pricing"] == "https://cloud.google.com/run/pricing"


def test_gcp_assistant_account_guidance_does_not_fabricate():
    res = gcp_assistant("Show my project billing quota", topic="account")
    assert res["account_access"] == "unavailable_in_sandbox"
    assert "gcloud" in res["suggested_command"]


def test_gcp_assistant_status_handles_offline_fallback(monkeypatch):
    def _fail(*args, **kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr("backend.tools.httpx.get", _fail)
    res = gcp_assistant("Check Cloud Run service status", topic="status")
    assert res["live_status_checked"] is False
    assert "status.cloud.google.com" in res["status_note"]


def test_learning_assistant_tracks_session_progress():
    ctx = SimpleNamespace(state={})
    r1 = learning_assistant("explain", "Kubernetes pods", difficulty="beginner", tool_context=ctx)
    assert r1["progress"]["topics_studied"] == ["Kubernetes pods"]
    assert r1["progress"]["quizzes_started"] == 0

    r2 = learning_assistant("quiz", "Kubernetes pods", tool_context=ctx)
    assert r2["progress"]["quizzes_started"] == 1

    r3 = learning_assistant(
        "check_answer",
        "Kubernetes pods",
        user_answer="A pod is the smallest deployable unit in Kubernetes.",
        tool_context=ctx,
    )
    assert r3["progress"]["answers_checked"] == 1
    assert ctx.state["learning_progress"]["last_topic"] == "Kubernetes pods"


def test_send_resource_link_validates_urls():
    ok = send_resource_link(
        title="BigQuery Docs",
        url="https://cloud.google.com/bigquery/docs",
        description="Official BigQuery documentation",
        category="docs",
    )
    assert ok == {
        "status": "sent",
        "title": "BigQuery Docs",
        "url": "https://cloud.google.com/bigquery/docs",
        "description": "Official BigQuery documentation",
        "category": "docs",
    }

    bad = send_resource_link(title="Bad", url="javascript:alert(1)")
    assert bad["status"] == "error"
