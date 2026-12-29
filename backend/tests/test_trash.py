"""Deleting a job moves it to the Trash; it can be restored until it is removed for good."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.watchdog import reap

from .conftest import with_settings
from .test_flow import make_job
from .test_shares import done_job, share


def listed(client, headers, **params) -> list[str]:
    return [j["id"] for j in client.get("/api/jobs", params=params, headers=headers).json()]


def trash(client, headers, job_id):
    return client.delete(f"/api/jobs/{job_id}", headers=headers)


def test_a_deleted_job_moves_to_the_trash_and_can_be_restored(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id).json()["id"]
    assert trash(client, tokens["alice"], job_id).status_code == 204
    assert listed(client, tokens["alice"]) == []
    assert listed(client, tokens["alice"], state="trash") == [job_id]
    assert client.get("/api/jobs", params={"state": "trash"}, headers=tokens["alice"]).json()[0]["deleted_at"]
    assert client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).status_code == 200   # can be heard
    for url in (f"/api/jobs/{job_id}", f"/api/public/{link}"):
        assert client.get(url, headers=tokens["alice"]).status_code == 404
    assert share(client, tokens, job_id).status_code == 404
    assert trash(client, tokens["alice"], job_id).status_code == 404

    restored = client.post(f"/api/jobs/{job_id}/restore", headers=tokens["alice"])
    assert restored.status_code == 200 and restored.json()["deleted_at"] is None
    assert listed(client, tokens["alice"]) == [job_id]
    assert client.get(f"/api/public/{link}").status_code == 200                                  # the link is back


def test_only_a_trashed_job_can_be_restored_or_removed(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert client.post(f"/api/jobs/{job_id}/restore", headers=tokens["alice"]).status_code == 409
    assert client.delete(f"/api/trash/{job_id}", headers=tokens["alice"]).status_code == 409
    trash(client, tokens["alice"], job_id)
    assert client.post(f"/api/jobs/{job_id}/restore", headers=tokens["bob"]).status_code == 404
    assert client.delete(f"/api/trash/{job_id}", headers=tokens["bob"]).status_code == 404
    folder = app.state.settings.data_dir / "jobs" / job_id
    assert folder.exists()
    assert client.delete(f"/api/trash/{job_id}", headers=tokens["alice"]).status_code == 204
    assert app.state.store.get_job(job_id) is None and not folder.exists()


def test_emptying_the_trash_touches_only_your_own(client, tokens, drain):
    mine, theirs = done_job(client, tokens, drain), done_job(client, tokens, drain, "bob")
    kept = done_job(client, tokens, drain)
    trash(client, tokens["alice"], mine)
    trash(client, tokens["bob"], theirs)
    assert client.delete("/api/trash", headers=tokens["root"]).status_code == 204
    assert client.delete("/api/trash", headers=tokens["alice"]).status_code == 204
    assert listed(client, tokens["alice"], state="trash") == []
    assert listed(client, tokens["bob"], state="trash") == [theirs]
    assert listed(client, tokens["alice"]) == [kept]


def test_an_unfinished_job_cannot_be_trashed(client, tokens):
    job_id = make_job(client, tokens["alice"]).json()["id"]
    assert trash(client, tokens["alice"], job_id).status_code == 409


def test_the_watchdog_removes_jobs_that_stayed_too_long(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    trash(client, tokens["alice"], job_id)
    store, settings, now = app.state.store, app.state.settings, datetime.now(timezone.utc)
    reap(store, settings, now + timedelta(days=6))
    assert store.get_job(job_id)
    reap(store, settings, now + timedelta(days=8))
    assert store.get_job(job_id) is None
    assert not (settings.data_dir / "jobs" / job_id).exists()


def test_a_retention_of_zero_keeps_the_trash_until_emptied(settings, world, tokens, drain, client, app):
    job_id = done_job(client, tokens, drain)
    trash(client, tokens["alice"], job_id)
    forever = with_settings(settings, world, trash_retention_days=0)
    reap(forever.state.store, forever.state.settings, datetime.now(timezone.utc) + timedelta(days=999))
    assert app.state.store.get_job(job_id)
