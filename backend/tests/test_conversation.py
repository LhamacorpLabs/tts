"""A conversation: one job, several lines, each with its own voice."""
from __future__ import annotations

import dataclasses
import io
from datetime import datetime, timedelta, timezone

import pytest
import soundfile as sf

from app.config import Settings
from app.watchdog import reap

from .conftest import with_settings
from .test_flow import add_voice

from fastapi.testclient import TestClient


@pytest.fixture
def settings(settings):
    """These tests are about how conversations work, so the everyday users get them; the toggle has its own test."""
    return dataclasses.replace(settings, conversation_roles=("USER",))


def line(voice="aiden", text="Hello there.", kind="preset", **extra):
    return {"kind": kind, "voice": voice, "text": text, **extra}


def talk(client, headers, lines, **extra):
    return client.post("/api/jobs", json={"kind": "conversation", "lines": lines, **extra}, headers=headers)


def get(client, headers, job_id):
    return client.get(f"/api/jobs/{job_id}", headers=headers).json()


def test_lines_are_spoken_by_their_voices_and_joined_in_script_order(client, app, tokens, drain):
    voice = add_voice(client, tokens["alice"], name="Mine").json()
    lines = [line(text="One one.", instruct="excited"), line(voice["id"], "Two.", "clone"), line("ryan", "Three three.")]
    created = talk(client, tokens["alice"], lines, gap_seconds=0.5)
    assert created.status_code == 201
    assert created.json()["voice_label"] == "aiden, Mine, ryan"
    assert created.json()["text"] == "aiden: One one.\nMine: Two.\nryan: Three three."

    drain()

    done = get(client, tokens["alice"], created.json()["id"])
    assert done["state"] == "done" and done["progress"] == {"done": 3, "total": 3}
    # Preset lines are made together, then cloned ones, so the model is swapped once.
    assert [r["text"] for r in app.state.gpu.requests] == ["One one.", "Three three.", "Two."]
    assert app.state.gpu.load_log == ["preset", "clone"]
    assert app.state.gpu.requests[0]["instruct"] == "excited"
    # 40 ms per character from the fake, plus two pauses
    expected = 0.04 * (8 + 4 + 12) + 2 * 0.5
    assert abs(done["duration_seconds"] - expected) < 0.01
    spans = [item["span"] for item in done["lines"]]
    assert spans[0][0] == 0 and spans[2][1] == 1 and spans[0][1] < spans[1][0] < spans[1][1] < spans[2][0]
    assert abs((spans[1][1] - spans[1][0]) * done["duration_seconds"] - 0.16) < 0.01   # "Two." sits in the middle
    audio = client.get(done["audio_url"], headers=tokens["alice"]).content
    assert sf.info(io.BytesIO(audio)).samplerate == 24000


def test_bad_conversations_are_refused(client, tokens):
    alice = tokens["alice"]
    assert talk(client, alice, []).status_code == 422
    assert talk(client, alice, [line(text="  ")]).status_code == 422
    assert talk(client, alice, [line("nobody")]).status_code == 404
    assert talk(client, alice, [line(kind="conversation")]).status_code == 422
    assert talk(client, alice, [line()] * 41).status_code == 422
    assert talk(client, alice, [line(text="a" * 300), line(text="b" * 301)]).status_code == 422
    assert talk(client, alice, [line(text="a" * 300), line(text="b" * 300)]).status_code == 201
    assert talk(client, alice, [line()], gap_seconds=9).status_code == 422
    theirs = add_voice(client, tokens["bob"]).json()
    assert talk(client, alice, [line(), line(theirs["id"], "Hi", "clone")]).status_code == 404


def test_cloned_voice_in_a_conversation_is_counted_renamed_and_checked_on_retry(client, tokens, drain):
    alice = tokens["alice"]
    voice = add_voice(client, alice, name="Old").json()
    lines = [line(voice["id"], "Hi.", "clone"), line(text="Hello."), line(voice["id"], "Bye.", "clone")]
    job = talk(client, alice, lines).json()
    assert client.get("/api/voices", headers=alice).json()["clones"][0]["uses"] == 1

    client.patch(f"/api/voices/{voice['id']}", json={"name": "New"}, headers=alice)
    renamed = get(client, alice, job["id"])
    assert renamed["voice_label"] == "New, aiden" and renamed["text"].startswith("New: Hi.")

    client.post(f"/api/jobs/{job['id']}/cancel", headers=alice)
    client.delete(f"/api/voices/{voice['id']}", headers=alice)
    assert client.post(f"/api/jobs/{job['id']}/retry", headers=alice).status_code == 404


def test_an_effects_clip_of_a_conversation_keeps_its_lines(client, tokens, drain):
    alice = tokens["alice"]
    job = talk(client, alice, [line(), line("ryan")]).json()
    drain()
    clip = client.post(f"/api/jobs/{job['id']}/effects-clip", json={"speed": 1.5}, headers=alice)
    assert clip.status_code == 201
    assert [item["voice"] for item in clip.json()["lines"]] == ["aiden", "ryan"]


def test_a_long_conversation_gets_longer_than_a_single_clip_before_it_is_stopped(settings, world, tokens):
    app = with_settings(settings, world, job_max_run_seconds=100.0)
    client = TestClient(app)
    job = talk(client, tokens["alice"], [line()] * 10).json()
    store = app.state.store
    store.claim(job["id"], "someone")
    store.set_progress(job["id"], 0, 10)
    now = datetime.now(timezone.utc)
    assert reap(store, app.state.settings, now + timedelta(seconds=400)) == 0
    assert reap(store, app.state.settings, now + timedelta(seconds=600)) == 1


def test_analytics_counts_each_voice_of_a_conversation(client, tokens):
    talk(client, tokens["alice"], [line(), line("ryan"), line()])
    stats = client.get("/api/admin/stats?days=7&scope=all", headers=tokens["root"]).json()
    assert stats["kinds"]["conversation"] == 1
    assert sorted((v["name"], v["count"]) for v in stats["voices"]) == [("aiden", 1), ("ryan", 1)]


@pytest.mark.parametrize("roles, allowed", [
    (("TESTER",), {"tester", "mod", "root"}),             # the default: moderators and admins rank above testers
    (("MODERATOR",), {"mod", "root"}),
    (("USER", "TESTER"), {"alice", "tester", "mod", "root"}),   # open to everybody
    ((), set()),                                           # turned off
])
def test_who_gets_conversations(settings, world, tokens, roles, allowed):
    assert Settings.conversation_roles == ("TESTER",)
    client = TestClient(with_settings(settings, world, conversation_roles=roles))
    for name in ("alice", "tester", "mod", "root"):
        assert client.get("/api/config", headers=tokens[name]).json()["conversation_enabled"] is (name in allowed), name
        assert talk(client, tokens[name], [line()]).status_code == (201 if name in allowed else 403), name


def test_losing_the_role_stops_retries(settings, world, tokens):
    app = with_settings(settings, world, conversation_roles=("TESTER",))
    client = TestClient(app)
    job = talk(client, tokens["tester"], [line()]).json()
    client.post(f"/api/jobs/{job['id']}/cancel", headers=tokens["tester"])
    world.users["tester"]["roles"] = ["USER"]
    headers = {"Authorization": f"Bearer {world.issue_token('tester')}"}
    assert client.post(f"/api/jobs/{job['id']}/retry", headers=headers).status_code == 403


def test_a_shared_conversation_lists_each_speaker_once_in_speaking_order(client, tokens, drain):
    alice = tokens["alice"]
    voice = add_voice(client, alice, name="Mine").json()
    job = talk(client, alice, [line("ryan"), line(voice["id"], "Hi.", "clone"), line("ryan")]).json()
    drain()
    link = client.post(f"/api/jobs/{job['id']}/shares", json={}, headers=alice).json()
    shared = client.get(f"/api/public/{link['id']}").json()
    assert shared["speakers"] == [{"name": "ryan", "image_url": None}, {"name": "Mine", "image_url": None}]
