"""Music generation: who may use it, the second queue, and sharing one GPU between the two workers."""
from __future__ import annotations

import dataclasses
import io
import json

import pytest
import soundfile as sf
import yaml
from fastapi.testclient import TestClient

from app.auth import AuthClient
from app.main import create_app
from app.remote import MusicClient, RemoteManager
from app.smq import SmqClient
from app.watchdog import reap

from .conftest import CATALOG
from .fakes import FakeMusicWorker, FakeWorker
from .test_flow import make_job

SONG = {"style": "industrial metal", "instrumental": True, "duration": 10}


def build(settings, world, **changes):
    settings = dataclasses.replace(settings, **{"music_enabled": True, "music_worker_url": "http://gpu-1:9001",
                                                "storage_quota_bytes": 0, **changes})
    smq = SmqClient(settings.auth_api, settings.smq_api, settings.smq_username, settings.smq_password,
                    http=world.client, clock=lambda: world.now)
    auth = AuthClient(settings.auth_api, settings.token_cache_seconds, http=world.client, clock=lambda: world.now)
    gpu, music = FakeWorker(), FakeMusicWorker()
    catalog = yaml.safe_load(CATALOG.read_text())
    for queue in (settings.queue, settings.music_queue):
        smq.ensure_queue(queue, settings.visibility_seconds)
    app = create_app(
        settings, smq=smq, auth=auth, start_consumer=False,
        manager_factory=lambda row: RemoteManager(catalog, row["url"], row["token"], http=gpu.client, health_ttl=0),
        music_factory=lambda row: MusicClient(row["music_url"], row["token"], http=music.client, health_ttl=0))
    app.state.gpu, app.state.music = gpu, music
    return app


@pytest.fixture
def app(settings, world):
    return build(settings, world)


def song(client, headers, **extra):
    return client.post("/api/music", headers=headers, json={**SONG, **extra})


def job(client, headers, job_id):
    return client.get(f"/api/jobs/{job_id}", headers=headers).json()


# --- the toggle ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("who,allowed", [("alice", False), ("tester", True), ("mod", True), ("root", True)])
def test_only_the_testing_roles_may_make_music(client, tokens, who, allowed):
    assert (client.get("/api/config", headers=tokens[who]).json()["music"] is not None) is allowed
    assert song(client, tokens[who]).status_code == (201 if allowed else 403)


def test_switched_off_it_does_not_exist_for_anyone(settings, world, tokens):
    client = TestClient(build(settings, world, music_enabled=False))
    assert client.get("/api/config", headers=tokens["root"]).json()["music"] is None
    assert song(client, tokens["root"]).status_code == 404


def test_releasing_it_is_a_matter_of_adding_the_role(settings, world, tokens):
    client = TestClient(build(settings, world, music_roles=("USER", "ADMIN")))
    assert song(client, tokens["alice"]).status_code == 201


def test_retrying_checks_the_role_again(client, tokens, app, drain, world):
    app.state.music.fail_with = "RuntimeError: no"
    job_id = song(client, tokens["tester"]).json()["id"]
    drain()
    assert job(client, tokens["tester"], job_id)["state"] == "failed"
    world.users["tester"]["roles"] = ["USER"]
    fresh = {"Authorization": f"Bearer {world.issue_token('tester')}"}
    assert client.post(f"/api/jobs/{job_id}/retry", headers=fresh).status_code == 403
    assert job(client, fresh, job_id)["state"] == "failed"          # still theirs to read


@pytest.mark.parametrize("bad", [{"style": " "}, {"duration": 5}, {"duration": 121}, {"instrumental": False},
                                 {"model": "turbo"}, {"steps": 99}, {"guidance": 9}, {"lyrics": "x" * 2001}])
def test_bad_requests_are_refused(client, tokens, bad):
    assert song(client, tokens["root"], **bad).status_code == 422


def test_the_speech_endpoint_does_not_take_music(client, tokens):
    assert client.post("/api/jobs", headers=tokens["root"], json={"kind": "music", "text": "x"}).status_code == 422


# --- making a song ------------------------------------------------------------------------------------------

def test_a_song_is_made_and_kept_in_stereo(client, tokens, app, drain):
    created = song(client, tokens["tester"], seed=7).json()
    assert (created["kind"], created["state"], created["params"]["seed"]) == ("music", "queued", 7)
    drain()
    done = job(client, tokens["tester"], created["id"])
    assert done["state"] == "done" and round(done["duration_seconds"]) == 10
    assert app.state.music.requests == [{"style": "industrial metal", "lyrics": "", "duration": 10, "instrumental": True,
                                         "seed": 7, "model": "nf4", "steps": 30, "guidance": 1.7}]
    for fmt in ("wav", "mp3"):
        res = client.get(f"/api/jobs/{created['id']}/audio?format={fmt}", headers=tokens["tester"])
        assert sf.read(io.BytesIO(res.content), always_2d=True)[0].shape[1] == 2


def test_songs_are_part_of_the_same_history(client, tokens, drain):
    song_id = song(client, tokens["root"]).json()["id"]
    speech_id = make_job(client, tokens["root"]).json()["id"]
    drain()
    assert sorted(j["id"] for j in client.get("/api/jobs", headers=tokens["root"]).json()) == sorted([song_id, speech_id])


def test_effects_are_refused_for_songs(client, tokens, drain):
    job_id = song(client, tokens["root"]).json()["id"]
    drain()
    for path, body in (("render", {"reverb": 0.5}), ("effects-clip", {"reverb": 0.5}),
                       ("shares", {"effects": {"reverb": 0.5}})):
        assert client.post(f"/api/jobs/{job_id}/{path}", headers=tokens["root"], json=body).status_code == 422, path
    assert client.post(f"/api/jobs/{job_id}/shares", headers=tokens["root"], json={}).status_code == 201


# --- one GPU ------------------------------------------------------------------------------------------------

def test_each_worker_is_asked_to_free_the_gpu_before_the_other_uses_it(client, tokens, app, drain):
    seen = []
    music, gpu = app.state.music, app.state.gpu
    for fake, name in ((music, "music"), (gpu, "speech")):
        def handle(request, fake=fake, name=name, inner=fake.handle):
            if request.url.path.startswith("/v1/"):
                seen.append((name, request.url.path.removeprefix("/v1/")))
            if name == "speech" and request.url.path == "/v1/unload":
                return type(inner(request))(200, json={"unloaded": []})
            return inner(request)
        fake.client._transport.handler = handle
    song(client, tokens["root"])
    make_job(client, tokens["root"])
    drain()
    assert seen.index(("speech", "unload")) < seen.index(("music", "generate"))
    assert seen.index(("music", "unload")) < seen.index(("speech", "synthesize"))


def test_the_two_queues_take_turns(client, tokens, app, drain):
    ids = [song(client, tokens["root"]).json()["id"] for _ in range(2)]
    ids += [make_job(client, tokens["root"]).json()["id"] for _ in range(2)]
    consumer = app.state.pool.consumers[0]
    kinds = []
    for _ in range(4):
        assert consumer.run_once()
        done = [j for j in (app.state.store.get_job(i) for i in ids) if j["state"] == "done" and j["id"] not in kinds]
        kinds += [j["id"] for j in done]
    assert [app.state.store.get_job(i)["kind"] for i in kinds] == ["preset", "music", "preset", "music"]


def test_music_waits_while_its_worker_is_down_and_speech_goes_on(client, tokens, app, drain):
    app.state.music.down = True
    song_id = song(client, tokens["root"]).json()["id"]
    speech_id = make_job(client, tokens["root"]).json()["id"]
    drain()
    assert job(client, tokens["root"], song_id)["state"] == "queued"
    assert job(client, tokens["root"], speech_id)["state"] == "done"
    app.state.music.down = False
    drain()
    assert job(client, tokens["root"], song_id)["state"] == "done"


def test_a_worker_without_a_music_address_leaves_songs_alone(settings, world, tokens):
    app = build(settings, world, music_worker_url="")
    client = TestClient(app)
    job_id = song(client, tokens["root"]).json()["id"]
    assert app.state.pool.consumers[0].run_once() is False
    added = client.patch(f"/api/admin/workers/{app.state.store.list_workers()[0]['id']}", headers=tokens["root"],
                         json={"music_url": "http://192.168.1.20:9001"})
    assert added.json()["music_url"] == "http://192.168.1.20:9001" and added.json()["music_online"] is True
    assert app.state.pool.consumers[0].run_once() is True
    assert job(client, tokens["root"], job_id)["state"] == "done"


def test_a_stuck_queued_song_is_sent_again_to_the_music_queue(settings, world, tokens):
    app = build(settings, world, sweep_after_seconds=0.000001)
    job_id = song(TestClient(app), tokens["root"]).json()["id"]
    world.messages(app.state.settings.music_queue).clear()
    app.state.store._exec("UPDATE jobs SET queued_at='2000-01-01', created_at='2000-01-01' WHERE id=?", (job_id,))
    assert app.state.pool.consumers[0].sweep() == 1
    assert [json.loads(m["body"])["jobId"] for m in world.messages(app.state.settings.music_queue)] == [job_id]
    assert world.messages(app.state.settings.queue) == []


def test_a_song_may_run_longer_than_speech(client, tokens, app):
    job_id = song(client, tokens["root"]).json()["id"]
    store, settings = app.state.store, app.state.settings
    store.claim(job_id, "x:1")
    store._exec("UPDATE jobs SET started_at=? WHERE id=?", ("2030-01-01T00:00:00+00:00", job_id))
    from datetime import datetime
    reap(store, settings, datetime.fromisoformat("2030-01-01T00:10:00+00:00"))
    assert store.get_job(job_id)["state"] == "running"
    reap(store, settings, datetime.fromisoformat("2030-01-01T01:20:00+00:00"))
    assert store.get_job(job_id)["state"] == "failed"


def test_a_song_saved_with_the_old_engines_settings_can_still_be_made(client, tokens, app, drain):
    job_id = song(client, tokens["root"]).json()["id"]
    old = {"duration": 10, "instrumental": True, "seed": 3, "model": "turbo", "use_lm": True, "shift": 3.0}
    app.state.store._exec("UPDATE jobs SET params=? WHERE id=?", (json.dumps(old), job_id))
    drain()
    assert job(client, tokens["root"], job_id)["state"] == "done"
    assert app.state.music.requests[-1]["model"] == "nf4"
