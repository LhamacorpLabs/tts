"""The analytics numbers and who may read them."""
from __future__ import annotations

from datetime import datetime, timezone

from app.stats import build_stats

from .test_flow import make_job

NOW = datetime(2026, 12, 20, 15, 0, tzinfo=timezone.utc)      # a Sunday


def row(created="2026-12-20T10:00:00+00:00", **kw):
    base = {"owner_id": "u1", "owner_name": "anna", "kind": "preset", "voice": "aiden", "voice_label": "aiden",
            "language": "English", "state": "done", "error": None, "worker_name": "gpu-a", "chars": 100,
            "duration_seconds": 10.0, "created_at": created, "queued_at": created,
            "started_at": "2026-12-20T10:00:04+00:00", "finished_at": "2026-12-20T10:00:09+00:00"}
    return {**base, **kw}


def test_totals_compare_with_the_previous_window_and_daily_buckets_are_filled():
    rows = [row(), row(state="failed", error="boom", duration_seconds=None),
            row("2026-12-19T09:00:00+00:00", state="cancelled"),
            row("2026-12-12T09:00:00+00:00")]                 # 8 days ago: in the previous 7-day window
    s = build_stats(rows, 7, NOW)
    assert (s["totals"]["jobs"], s["totals"]["done"], s["totals"]["failed"], s["totals"]["cancelled"]) == (3, 1, 1, 1)
    assert s["totals"]["audio_seconds"] == 10.0 and s["totals"]["chars"] == 300
    assert s["previous"]["jobs"] == 1
    assert [d["date"] for d in s["daily"]][0] == "2026-12-14" and s["daily"][-1]["date"] == "2026-12-20"
    assert s["daily"][-1]["done"] == 1 and s["daily"][-1]["failed"] == 1 and s["daily"][0]["jobs"] == 0
    assert [e["error"] for e in s["errors"]] == ["boom"]


def test_breakdowns_heatmap_and_queue_wait():
    rows = [row(voice_label="Anna", kind="clone", language="German"), row(), row(),
            row(started_at="2026-12-20T10:03:00+00:00")]      # waited 180 s
    s = build_stats(rows, 7, NOW)
    assert s["kinds"] == {"preset": 3, "clone": 1, "conversation": 0}
    assert s["voices"][0] == {"name": "aiden", "kind": "preset", "count": 3}
    assert s["languages"][0] == {"name": "English", "count": 3}
    assert s["heatmap"][6][10] == 4                            # Sunday 10:00 UTC
    assert s["wait"]["buckets"] == [3, 0, 0, 0, 0, 1, 0] and s["wait"]["within_10s"] == 3
    assert s["wait"]["median"] == 4.0 and s["wait"]["p95"] == 180.0


def test_gpu_rows_use_the_worker_name_and_speed_inputs():
    rows = [row(), row(worker_name=None), row(worker_name="gpu-a", state="failed", error="x"),
            row(state="queued", started_at=None, finished_at=None)]
    g = {x["name"]: x for x in build_stats(rows, 7, NOW)["gpus"]}
    assert g["gpu-a"]["jobs"] == 2 and g["gpu-a"]["failed"] == 1 and g["gpu-a"]["audio_seconds"] == 10.0
    assert g["gpu-a"]["render_seconds"] == 5.0
    assert list(g) == ["gpu-a"]                                 # the job with no worker is not listed


def test_users_only_when_asked():
    rows = [row(), row(owner_id="u2", owner_name="bob")]
    assert build_stats(rows, 7, NOW)["users"] is None
    users = build_stats(rows, 7, NOW, include_users=True, clone_counts={"u1": 2})["users"]
    assert {u["name"]: u["cloned_voices"] for u in users} == {"anna": 2, "bob": 0}


def test_an_empty_window_is_all_zeros():
    s = build_stats([], 30, NOW)
    assert s["totals"]["jobs"] == 0 and len(s["daily"]) == 30 and s["wait"]["median"] == 0 and s["voices"] == []


# --- the endpoint -------------------------------------------------------------------------------------------

def test_only_admins_and_moderators_read_stats(client, tokens):
    assert client.get("/api/admin/stats").status_code == 401
    assert client.get("/api/admin/stats", headers=tokens["alice"]).status_code == 403
    assert client.get("/api/admin/stats?days=0", headers=tokens["root"]).status_code == 422
    assert client.get("/api/admin/stats?scope=x", headers=tokens["root"]).status_code == 422


def test_admin_sees_everyone_moderator_gets_no_user_table_and_me_is_filtered(client, tokens):
    make_job(client, tokens["alice"])
    make_job(client, tokens["bob"], text="Another one")
    admin = client.get("/api/admin/stats", headers=tokens["root"]).json()
    assert admin["totals"]["jobs"] == 2 and {u["name"] for u in admin["users"]} == {"alice", "bob"}
    mod = client.get("/api/admin/stats", headers=tokens["mod"]).json()
    assert mod["totals"]["jobs"] == 2 and mod["users"] is None
    mine = client.get("/api/admin/stats?scope=me", headers=tokens["root"]).json()
    assert mine["totals"]["jobs"] == 0 and mine["users"] is None


def test_a_finished_job_records_which_worker_ran_it(client, tokens, drain):
    make_job(client, tokens["alice"])
    drain()
    gpus = client.get("/api/admin/stats", headers=tokens["root"]).json()["gpus"]
    assert [(g["name"], g["jobs"], g["done"]) for g in gpus] == [("default", 1, 1)]
