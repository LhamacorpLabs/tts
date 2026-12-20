"""Per-user storage quota: sizes are recorded with each file, summed per user, and checked before new audio is kept."""
from __future__ import annotations

import sqlite3
from contextlib import closing

from app.db import Store

from .conftest import with_settings
from .test_flow import add_voice, make_job
from .test_shares import done_job, share


def used(client, headers) -> int:
    return client.get("/api/storage", headers=headers).json()["used_bytes"]


def test_usage_counts_jobs_voices_and_share_copies_and_drops_on_delete(client, tokens, drain):
    assert client.get("/api/storage", headers=tokens["alice"]).json() == {
        "used_bytes": 0, "quota_bytes": 100_000_000, "breakdown": {"audio": 0, "voices": 0, "share_copies": 0}}
    voice = add_voice(client, tokens["alice"]).json()
    after_voice = used(client, tokens["alice"])
    assert after_voice > 0
    job_id = done_job(client, tokens, drain)
    after_job = used(client, tokens["alice"])
    assert after_job > after_voice
    share(client, tokens, job_id, effects={"speed": 1.5})
    assert used(client, tokens["alice"]) > after_job
    parts = client.get("/api/storage", headers=tokens["alice"]).json()
    assert all(v > 0 for v in parts["breakdown"].values()) and sum(parts["breakdown"].values()) == parts["used_bytes"]
    assert used(client, tokens["bob"]) == 0                       # nobody else's files count
    assert client.delete(f"/api/jobs/{job_id}", headers=tokens["alice"]).status_code == 204
    assert used(client, tokens["alice"]) == after_voice          # the job and its share copy are gone
    client.delete(f"/api/voices/{voice['id']}", headers=tokens["alice"])
    assert used(client, tokens["alice"]) == 0


def test_a_voice_that_does_not_fit_is_refused_and_leaves_no_file(settings, world, tokens, tmp_path):
    from fastapi.testclient import TestClient
    tiny = TestClient(with_settings(settings, world, storage_quota_bytes=50_000))
    assert add_voice(tiny, tokens["alice"], seconds=1.0).status_code == 201     # about 32 kB
    refused = add_voice(tiny, tokens["alice"], seconds=1.0)
    assert refused.status_code == 413 and "storage" in refused.json()["detail"]
    assert len(list((tmp_path / "voices").iterdir())) == 1
    assert add_voice(tiny, tokens["bob"], seconds=1.0).status_code == 201       # the limit is per user


def test_a_user_at_the_limit_cannot_start_or_retry_jobs_or_make_share_copies(settings, world, tokens, drain):
    from fastapi.testclient import TestClient
    app = with_settings(settings, world, storage_quota_bytes=1)
    tiny = TestClient(app)
    assert make_job(tiny, tokens["alice"]).status_code == 201                  # nothing stored yet
    for consumer in app.state.pool.consumers:
        while consumer.run_once():
            pass
    assert used(tiny, tokens["alice"]) > 1
    assert make_job(tiny, tokens["alice"]).status_code == 413
    job_id = tiny.get("/api/jobs", headers=tokens["alice"]).json()[0]["id"]
    assert share(tiny, tokens, job_id, effects={"speed": 1.5}).status_code == 413
    assert share(tiny, tokens, job_id).status_code == 201                      # a link without a copy costs nothing
    assert tiny.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).status_code == 200   # playing still works


def test_zero_means_no_limit(settings, world, tokens):
    from fastapi.testclient import TestClient
    free = TestClient(with_settings(settings, world, storage_quota_bytes=0))
    assert add_voice(free, tokens["alice"]).status_code == 201
    assert add_voice(free, tokens["alice"]).status_code == 201


def test_backfill_fills_sizes_of_older_rows_once(tmp_path):
    store = Store(tmp_path / "old.db")
    audio = tmp_path / "a.wav"
    audio.write_bytes(b"x" * 1234)
    store.add_voice(voice_id="v1", owner_id="u", owner_name="u", name="n", ref_text="t", ref_path=str(audio), consent_text="c")
    store.add_voice(voice_id="v2", owner_id="u", owner_name="u", name="n", ref_text="t", ref_path=str(tmp_path / "gone.wav"), consent_text="c")
    assert store.storage_used("u") == 0
    assert store.backfill_sizes() == 2 and store.storage_used("u") == 1234
    assert store.backfill_sizes() == 0                                           # nothing left to do
    with closing(sqlite3.connect(store.path)) as conn:
        assert conn.execute("SELECT size_bytes FROM voices WHERE id='v2'").fetchone()[0] == 0   # a missing file counts as 0


def test_each_job_and_voice_reports_its_size(client, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    assert voice["size_bytes"] > 0
    job_id = done_job(client, tokens, drain)
    job = client.get(f"/api/jobs/{job_id}", headers=tokens["alice"]).json()
    assert job["size_bytes"] > 0
    assert job["size_bytes"] + voice["size_bytes"] == used(client, tokens["alice"])
