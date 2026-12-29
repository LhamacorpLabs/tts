"""Share links: creating them, the public routes, PINs and lockout, expiry, effects, and cleanup."""
from __future__ import annotations

import io
import time

import soundfile as sf

from app import shares as sharing
from .test_flow import make_job

PIN = "482913"


def done_job(client, tokens, drain, who="alice"):
    job = make_job(client, tokens[who]).json()
    drain()
    return job["id"]


def share(client, tokens, job_id, who="alice", **body):
    return client.post(f"/api/jobs/{job_id}/shares", json=body, headers=tokens[who])


def duration(response) -> float:
    return sf.info(io.BytesIO(response.content)).duration


# --- creating -----------------------------------------------------------------------------------------------

def test_a_public_link_plays_without_logging_in(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    created = share(client, tokens, job_id)
    assert created.status_code == 201
    link = created.json()
    assert link["path"] == f"/s/{link['id']}" and not link["has_pin"] and link["expires_at"] is None

    meta = client.get(f"/api/public/{link['id']}")           # no Authorization header
    assert meta.status_code == 200
    body = meta.json()
    assert body["requires_pin"] is False and body["voice_label"] and body["duration_seconds"] > 0
    assert body["text"] is None and body["allow_download"] is False   # the text is private unless the owner shows it

    audio = client.get(body["audio_url"])
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav" and duration(audio) > 0


def test_the_owner_chooses_whether_to_show_the_text(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, show_text=True).json()
    assert client.get(f"/api/public/{link['id']}").json()["text"] == "Hello there. How are you?"


def test_only_the_owner_can_create_list_and_revoke(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert share(client, tokens, job_id, who="bob").status_code == 404
    link = share(client, tokens, job_id).json()
    assert client.get(f"/api/jobs/{job_id}/shares", headers=tokens["bob"]).status_code == 404
    assert client.delete(f"/api/shares/{link['id']}", headers=tokens["bob"]).status_code == 404
    assert client.delete(f"/api/shares/{link['id']}").status_code == 401
    assert client.get(f"/api/public/{link['id']}").status_code == 200       # still alive after those attempts


def test_only_a_finished_job_can_be_shared(client, tokens):
    job = make_job(client, tokens["alice"]).json()
    assert share(client, tokens, job["id"]).status_code == 404


def test_the_pin_must_be_six_to_ten_digits(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    for bad in ("1234", "12345678901", "12ab56", "１２３４５６"):
        assert share(client, tokens, job_id, pin=bad).status_code == 422
    assert share(client, tokens, job_id, pin="123456").status_code == 201
    assert share(client, tokens, job_id, pin="1234567890").status_code == 201


def test_list_shows_the_job_links_and_the_job_counts_them(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert client.get("/api/jobs", headers=tokens["alice"]).json()[0]["shares"] == 0
    a = share(client, tokens, job_id, pin=PIN).json()
    b = share(client, tokens, job_id, allow_download=True).json()
    listed = client.get(f"/api/jobs/{job_id}/shares", headers=tokens["alice"]).json()
    assert {s["id"] for s in listed} == {a["id"], b["id"]}
    assert client.get("/api/jobs", headers=tokens["alice"]).json()[0]["shares"] == 2
    assert client.get(f"/api/jobs/{job_id}", headers=tokens["alice"]).json()["shares"] == 2


# --- PIN ----------------------------------------------------------------------------------------------------

def test_a_pin_link_hides_everything_until_unlocked(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN, show_text=True).json()
    assert link["has_pin"]

    gate = client.get(f"/api/public/{link['id']}").json()
    assert gate == {"requires_pin": True, "locked_seconds": 0}            # not even the voice name
    assert client.get(f"/api/public/{link['id']}/audio").status_code == 403
    assert client.get(f"/api/public/{link['id']}/audio?access=1.forged").status_code == 403

    unlocked = client.post(f"/api/public/{link['id']}/unlock", json={"pin": PIN})
    assert unlocked.status_code == 200
    body = unlocked.json()
    assert body["text"] and "access=" in body["audio_url"]
    assert client.get(body["audio_url"]).status_code == 200


def test_the_pin_is_stored_hashed(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN).json()
    stored = app.state.store.get_share(link["id"])["pin_hash"]
    assert PIN not in stored and sharing.check_pin(PIN, stored) and not sharing.check_pin("000000", stored)


def test_an_access_token_works_for_its_own_link_only(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    one = share(client, tokens, job_id, pin=PIN).json()["id"]
    two = share(client, tokens, job_id, pin=PIN).json()["id"]
    access = client.post(f"/api/public/{one}/unlock", json={"pin": PIN}).json()["audio_url"].split("access=")[1]
    assert client.get(f"/api/public/{one}/audio?access={access}").status_code == 200
    assert client.get(f"/api/public/{two}/audio?access={access}").status_code == 403


def test_an_access_token_expires():
    now = [1000.0]
    signer = sharing.AccessSigner(key=b"k" * 32, clock=lambda: now[0])
    access = signer.issue("tok")
    assert signer.valid("tok", access) and not signer.valid("other", access)
    now[0] += sharing.ACCESS_SECONDS + 1
    assert not signer.valid("tok", access)


def test_wrong_pins_count_down_then_lock_and_the_right_pin_is_refused_while_locked(client, tokens, drain, app):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN).json()["id"]
    url = f"/api/public/{link}/unlock"
    for left in (4, 3, 2, 1):
        wrong = client.post(url, json={"pin": "000000"})
        assert wrong.status_code == 403 and wrong.json()["detail"] == f"Wrong PIN. {left} {'try' if left == 1 else 'tries'} left."
    locked = client.post(url, json={"pin": "000000"})
    assert locked.status_code == 429 and "15 minutes" in locked.json()["detail"] and int(locked.headers["retry-after"]) > 800
    assert client.post(url, json={"pin": PIN}).status_code == 429          # the right PIN does not get past a lock
    assert client.get(f"/api/public/{link}").json()["locked_seconds"] > 800

    app.state.store._exec("UPDATE shares SET locked_until=? WHERE id=?", ("2000-01-01T00:00:00+00:00", link))
    assert client.post(url, json={"pin": PIN}).status_code == 200          # the lock timed out


def test_a_right_pin_resets_the_count(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN).json()["id"]
    url = f"/api/public/{link}/unlock"
    for _ in range(4):
        client.post(url, json={"pin": "000000"})
    assert client.post(url, json={"pin": PIN}).status_code == 200
    assert client.post(url, json={"pin": "000000"}).json()["detail"].startswith("Wrong PIN. 4 tries")


def test_unlocking_a_public_link_just_works(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id).json()["id"]
    assert client.post(f"/api/public/{link}/unlock", json={"pin": ""}).status_code == 200


# --- download -----------------------------------------------------------------------------------------------

def test_download_only_when_the_owner_allows_it(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    play_only = share(client, tokens, job_id).json()["id"]
    assert client.get(f"/api/public/{play_only}/audio?download=true").status_code == 403
    assert client.get(f"/api/public/{play_only}/audio").status_code == 200

    open_dl = share(client, tokens, job_id, allow_download=True).json()["id"]
    assert client.get(f"/api/public/{open_dl}").json()["allow_download"] is True
    saved = client.get(f"/api/public/{open_dl}/audio?download=true")
    assert saved.status_code == 200 and saved.headers["content-disposition"].startswith("attachment")
    mp3 = client.get(f"/api/public/{open_dl}/audio?download=true&format=mp3")
    assert mp3.status_code == 200 and mp3.headers["content-type"] == "audio/mpeg" and ".mp3" in mp3.headers["content-disposition"]
    assert client.get(f"/api/public/{open_dl}/audio?format=mp3").status_code == 403
    assert client.get(f"/api/public/{play_only}/audio?download=true&format=mp3").status_code == 403


# --- expiry and revoking ------------------------------------------------------------------------------------

def test_a_link_stops_working_when_it_expires(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, expires_in_hours=24).json()
    assert link["expires_at"] and not link["expired"]
    assert client.get(f"/api/public/{link['id']}").status_code == 200
    app.state.store._exec("UPDATE shares SET expires_at=? WHERE id=?", ("2000-01-01T00:00:00+00:00", link["id"]))
    for path in ("", "/audio"):
        assert client.get(f"/api/public/{link['id']}{path}").status_code == 404
    assert client.get(f"/api/jobs/{job_id}/shares", headers=tokens["alice"]).json()[0]["expired"] is True
    assert client.get("/api/jobs", headers=tokens["alice"]).json()[0]["shares"] == 0


def test_expiry_must_be_positive(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert share(client, tokens, job_id, expires_in_hours=0).status_code == 422
    assert share(client, tokens, job_id, expires_in_hours=-5).status_code == 422


def test_revoking_kills_the_link(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id).json()["id"]
    assert client.delete(f"/api/shares/{link}", headers=tokens["alice"]).status_code == 204
    assert client.get(f"/api/public/{link}").status_code == 404
    assert client.get(f"/api/public/{link}/audio").status_code == 404
    assert client.post(f"/api/public/{link}/unlock", json={"pin": PIN}).status_code == 404


def test_unknown_links_are_404_everywhere(client):
    assert client.get("/api/public/nope").status_code == 404
    assert client.get("/api/public/nope/audio").status_code == 404
    assert client.post("/api/public/nope/unlock", json={"pin": PIN}).status_code == 404


def test_deleting_the_job_removes_its_links_and_files(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, effects={"speed": 1.5}).json()["id"]
    copy = app.state.store.get_share(link)["audio_path"]
    assert copy
    assert client.delete(f"/api/jobs/{job_id}", headers=tokens["alice"]).status_code == 204
    assert client.delete(f"/api/trash/{job_id}", headers=tokens["alice"]).status_code == 204
    assert client.get(f"/api/public/{link}").status_code == 404
    assert app.state.store.get_share(link) is None
    assert not __import__("pathlib").Path(copy).exists()


# --- effects ------------------------------------------------------------------------------------------------

def test_a_link_with_effects_serves_the_rendered_copy_and_the_original_is_untouched(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    original = client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"])

    plain = share(client, tokens, job_id).json()
    assert plain["with_effects"] is False
    neutral = share(client, tokens, job_id, effects={}).json()               # all-defaults means no effects
    assert neutral["with_effects"] is False
    fast = share(client, tokens, job_id, effects={"speed": 2.0}).json()
    assert fast["with_effects"] is True

    shared_plain = client.get(f"/api/public/{plain['id']}/audio")
    shared_fast = client.get(f"/api/public/{fast['id']}/audio")
    assert duration(shared_plain) == duration(original)
    assert duration(shared_fast) < duration(original) * 0.6                  # twice the speed, about half as long
    assert client.get(f"/api/public/{fast['id']}").json()["duration_seconds"] < duration(original) * 0.6
    assert client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content == original.content


def test_effects_are_validated(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert share(client, tokens, job_id, effects={"speed": 9}).status_code == 422


def test_opens_are_counted(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id).json()["id"]
    for _ in range(3):
        client.get(f"/api/public/{link}")
    assert client.get(f"/api/jobs/{job_id}/shares", headers=tokens["alice"]).json()[0]["opened"] == 3


# --- the owner can look the PIN up ---------------------------------------------------------------------------

def test_the_owner_can_read_the_pin_back_but_nobody_else_can(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN).json()
    assert link["pin"] == PIN                                                  # shown when it is created
    listed = client.get(f"/api/jobs/{job_id}/shares", headers=tokens["alice"]).json()
    assert listed[0]["pin"] == PIN and listed[0]["has_pin"]                    # and any time later
    assert client.get(f"/api/jobs/{job_id}/shares", headers=tokens["bob"]).status_code == 404

    for response in (client.get(f"/api/public/{link['id']}"), client.post(f"/api/public/{link['id']}/unlock", json={"pin": PIN})):
        assert PIN not in response.text                                         # the listener side never carries it
    assert PIN not in client.get(f"/api/public/{link['id']}/audio?access=x").text


def test_a_public_link_has_no_pin(client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    assert share(client, tokens, job_id).json()["pin"] is None


def test_a_link_made_before_pins_were_kept_still_works_and_reports_no_pin(app, client, tokens, drain):
    job_id = done_job(client, tokens, drain)
    link = share(client, tokens, job_id, pin=PIN).json()["id"]
    app.state.store._exec("UPDATE shares SET pin_plain=NULL WHERE id=?", (link,))   # as an older row would be
    listed = client.get(f"/api/jobs/{job_id}/shares", headers=tokens["alice"]).json()[0]
    assert listed["has_pin"] is True and listed["pin"] is None
    assert client.post(f"/api/public/{link}/unlock", json={"pin": PIN}).status_code == 200


def test_an_older_database_gets_the_pin_column(tmp_path):
    import sqlite3
    from app.db import Store
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE shares (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, owner_id TEXT NOT NULL, pin_hash TEXT, audio_path TEXT,"
                     " allow_download INTEGER NOT NULL DEFAULT 0, show_text INTEGER NOT NULL DEFAULT 0, expires_at TEXT, created_at TEXT NOT NULL,"
                     " opened INTEGER NOT NULL DEFAULT 0, failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT)")
        conn.execute("INSERT INTO shares(id, job_id, owner_id, pin_hash, created_at) VALUES ('t','j','o','h','2026-01-01')")
    store = Store(path)
    assert store.get_share("t")["pin_plain"] is None
