"""The whole path through the API, the queue and the consumer, with fake auth, fake SMQ and a fake engine."""
from __future__ import annotations

from .conftest import wav_bytes, with_settings
import httpx
from fastapi.testclient import TestClient


def make_job(client, headers, **overrides):
    body = {"kind": "preset", "voice": "aiden", "text": "Hello there. How are you?", "language": "English"}
    body.update(overrides)
    return client.post("/api/jobs", json=body, headers=headers)


def add_voice(client, headers, name="My voice", consent="true", seconds=3.0):
    return client.post("/api/voices", headers=headers,
                       data={"name": name, "transcript": "hello there", "consent": consent},
                       files={"file": ("ref.wav", wav_bytes(seconds), "audio/wav")})


def queue_counts(client, headers):
    return client.get("/api/queue", headers=headers).json()["queues"]


# --- login --------------------------------------------------------------------------------------------------

def test_requires_a_valid_token(client, tokens):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    me = client.get("/api/me", headers=tokens["alice"]).json()
    assert me["username"] == "alice" and not me["admin"]
    assert client.get("/api/me", headers=tokens["root"]).json()["admin"]
    assert client.get("/api/health").status_code == 200


# --- the main path ------------------------------------------------------------------------------------------

def test_a_preset_job_goes_through_the_queue_and_comes_back_as_audio(client, tokens, drain):
    job = make_job(client, tokens["alice"])
    assert job.status_code == 201 and job.json()["state"] == "queued"
    assert queue_counts(client, tokens["alice"])["preset"]["available"] == 1

    drain()

    done = client.get(f"/api/jobs/{job.json()['id']}", headers=tokens["alice"]).json()
    assert done["state"] == "done" and done["duration_seconds"] > 0.5
    assert done["progress"]["done"] == done["progress"]["total"] >= 1
    audio = client.get(done["audio_url"], headers=tokens["alice"])
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav"
    assert audio.content[:4] == b"RIFF"
    assert queue_counts(client, tokens["alice"])["preset"] == {"available": 0, "inFlight": 0, "delayed": 0}


def test_a_failing_job_is_reported_and_leaves_the_queue_clean(client, tokens, drain):
    job = make_job(client, tokens["alice"], text="this will go boom").json()
    drain()
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "fake engine failure" in failed["error"]
    assert queue_counts(client, tokens["alice"])["preset"]["available"] == 0


def test_cancelling_a_queued_job_skips_it_without_loading_a_model(client, app, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    cancelled = client.post(f"/api/jobs/{job['id']}/cancel", headers=tokens["alice"])
    assert cancelled.json()["state"] == "cancelled"
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "cancelled"
    assert app.state.gpu.load_log == []
    assert queue_counts(client, tokens["alice"])["preset"] == {"available": 0, "inFlight": 0, "delayed": 0}
    assert client.post(f"/api/jobs/{job['id']}/cancel", headers=tokens["alice"]).status_code == 409


def test_finished_jobs_can_be_deleted_but_active_ones_cannot(client, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    assert client.delete(f"/api/jobs/{job['id']}", headers=tokens["alice"]).status_code == 409
    drain()
    assert client.delete(f"/api/jobs/{job['id']}", headers=tokens["alice"]).status_code == 204
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).status_code == 404


# --- model swapping -----------------------------------------------------------------------------------------

def test_jobs_are_batched_by_model_to_limit_swaps(client, app, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    for _ in range(3):
        make_job(client, tokens["alice"])
    for _ in range(2):
        make_job(client, tokens["alice"], kind="clone", voice=voice["id"])
    drain()
    jobs = client.get("/api/jobs", headers=tokens["alice"]).json()
    assert len(jobs) == 5 and all(j["state"] == "done" for j in jobs)
    # max_streak is 2 in these tests: preset, preset, then clone, clone, then the leftover preset.
    assert app.state.gpu.load_log == ["preset", "clone", "preset"]


# --- redelivery ---------------------------------------------------------------------------------------------

def test_a_job_left_running_by_a_dead_consumer_is_picked_up_again(client, app, world, settings, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    app.state.smq.receive(settings.queue_name("preset"), 1, 60)       # a consumer takes the message...
    app.state.store.claim(job["id"], "dead-instance")                  # ...marks the job running, then dies
    assert drain() == 0                                                # still hidden
    world.now += 61
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


def test_a_job_that_keeps_coming_back_is_given_up_on(client, app, world, settings, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    for _ in range(3):                                                 # three receives, never deleted
        assert app.state.smq.receive(settings.queue_name("preset"), 1, 60)
        world.now += 61
    drain()
    gave_up = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert gave_up["state"] == "failed" and "Gave up" in gave_up["error"]


def test_a_malformed_message_is_dropped(app, world, settings, drain):
    app.state.smq.send(settings.queue_name("preset"), "not json")
    drain()
    assert app.state.smq.counts(settings.queue_name("preset"))["available"] == 0
    assert world.messages(settings.queue_name("preset")) == []


# --- voices and privacy -------------------------------------------------------------------------------------

def test_cloning_needs_consent_and_a_sensible_clip(client, tokens):
    assert add_voice(client, tokens["alice"], consent="false").status_code == 400
    assert add_voice(client, tokens["alice"], seconds=0.3).status_code == 422
    assert add_voice(client, tokens["alice"], seconds=60).status_code == 422
    garbage = client.post("/api/voices", headers=tokens["alice"],
                          data={"name": "x", "transcript": "y", "consent": "true"},
                          files={"file": ("a.wav", b"not audio", "audio/wav")})
    assert garbage.status_code == 422
    assert add_voice(client, tokens["alice"]).status_code == 201


def test_the_consent_is_recorded_with_the_voice(client, app, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    row = app.state.store.get_voice(voice["id"])
    assert "accepted by alice" in row["consent_text"] and row["consent_at"]


def test_cloned_voices_are_private_to_their_owner(client, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    assert client.get("/api/voices", headers=tokens["bob"]).json()["clones"] == []
    assert [v["id"] for v in client.get("/api/voices", headers=tokens["alice"]).json()["clones"]] == [voice["id"]]

    assert make_job(client, tokens["bob"], kind="clone", voice=voice["id"]).status_code == 404
    assert make_job(client, tokens["root"], kind="clone", voice=voice["id"]).status_code == 404  # not even admins

    ok = make_job(client, tokens["alice"], kind="clone", voice=voice["id"])
    assert ok.status_code == 201
    drain()
    assert client.get(f"/api/jobs/{ok.json()['id']}", headers=tokens["alice"]).json()["state"] == "done"

    assert client.delete(f"/api/voices/{voice['id']}", headers=tokens["bob"]).status_code == 404
    assert client.delete(f"/api/voices/{voice['id']}", headers=tokens["alice"]).status_code == 204


def test_users_only_see_their_own_jobs_and_admins_can_see_all(client, tokens):
    mine = make_job(client, tokens["alice"]).json()
    make_job(client, tokens["bob"])
    assert [j["id"] for j in client.get("/api/jobs", headers=tokens["alice"]).json()] == [mine["id"]]
    assert client.get(f"/api/jobs/{mine['id']}", headers=tokens["bob"]).status_code == 404
    assert client.get("/api/jobs?all=true", headers=tokens["bob"]).status_code == 403
    everyone = client.get("/api/jobs?all=true", headers=tokens["root"]).json()
    assert {j["owner"] for j in everyone} == {"alice", "bob"}
    assert client.get(f"/api/jobs/{mine['id']}", headers=tokens["root"]).status_code == 200


# --- validation and limits ----------------------------------------------------------------------------------

def test_bad_requests_are_refused(client, tokens):
    h = tokens["alice"]
    voice = add_voice(client, h).json()
    assert make_job(client, h, text="   ").status_code == 422
    assert make_job(client, h, text="x" * 5001).status_code == 422
    assert make_job(client, h, language="Klingon").status_code == 422
    assert make_job(client, h, kind="design").status_code == 422
    assert make_job(client, h, voice="nobody").status_code == 404
    assert make_job(client, h, kind="clone", voice=voice["id"], instruct="angry").status_code == 422


def test_a_user_cannot_queue_more_than_the_limit(settings, world, tokens):
    limited = TestClient(with_settings(settings, world, max_queued_per_user=2))
    statuses = [make_job(limited, tokens["alice"]).status_code for _ in range(3)]
    assert statuses == [201, 201, 429]
    assert make_job(limited, tokens["bob"]).status_code == 201  # the limit is per user


def test_when_the_queue_is_down_the_job_fails_cleanly(client, world, tokens):
    world.send_fails = True
    assert make_job(client, tokens["alice"]).status_code == 503
    jobs = client.get("/api/jobs", headers=tokens["alice"]).json()
    assert [j["state"] for j in jobs] == ["failed"]


# --- effects (phase 3) --------------------------------------------------------------------------------------

def finished_job(client, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    drain()
    return job["id"]


def wav_info(content: bytes):
    import io
    import soundfile as sf
    return sf.info(io.BytesIO(content))


def test_render_applies_effects_without_touching_the_original(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    original = client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content
    fast = client.post(f"/api/jobs/{job_id}/render", json={"speed": 2.0}, headers=tokens["alice"])
    assert fast.status_code == 200 and fast.content[:4] == b"RIFF"
    assert wav_info(fast.content).duration < wav_info(original).duration * 0.6
    wet = client.post(f"/api/jobs/{job_id}/render", json={"reverb": 0.8, "bass": 6, "pitch": -3, "telephone": True,
                                                         "compress": True}, headers=tokens["alice"])
    assert wet.status_code == 200
    assert client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content == original


def test_render_neutral_keeps_length_and_validates_ranges(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    original = client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content
    same = client.post(f"/api/jobs/{job_id}/render", json={}, headers=tokens["alice"])
    assert abs(wav_info(same.content).duration - wav_info(original).duration) < 0.01
    assert client.post(f"/api/jobs/{job_id}/render", json={"speed": 9}, headers=tokens["alice"]).status_code == 422


def test_render_is_private_and_needs_finished_audio(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    assert client.post(f"/api/jobs/{job_id}/render", json={}, headers=tokens["bob"]).status_code == 404
    assert client.post(f"/api/jobs/{job_id}/render", json={}).status_code == 401
    queued = make_job(client, tokens["alice"]).json()
    assert client.post(f"/api/jobs/{queued['id']}/render", json={}, headers=tokens["alice"]).status_code == 404


def test_effect_presets_are_saved_per_user_and_overwritten_by_name(client, tokens):
    made = client.post("/api/effect-presets", headers=tokens["alice"],
                       json={"name": "Radio", "settings": {"telephone": True, "reverb": 0.2}})
    assert made.status_code == 201 and made.json()["settings"]["telephone"] is True
    client.post("/api/effect-presets", headers=tokens["alice"], json={"name": "Radio", "settings": {"pitch": 2}})
    mine = client.get("/api/effect-presets", headers=tokens["alice"]).json()
    assert len(mine) == 1 and mine[0]["settings"]["pitch"] == 2 and mine[0]["settings"]["telephone"] is False
    assert client.get("/api/effect-presets", headers=tokens["bob"]).json() == []
    assert client.delete(f"/api/effect-presets/{mine[0]['id']}", headers=tokens["bob"]).status_code == 404
    assert client.delete(f"/api/effect-presets/{mine[0]['id']}", headers=tokens["alice"]).status_code == 204
    assert client.get("/api/effect-presets", headers=tokens["alice"]).json() == []
    assert client.post("/api/effect-presets", headers=tokens["alice"],
                       json={"name": " ", "settings": {}}).status_code == 422


# --- sweeper ------------------------------------------------------------------------------------------------

def test_the_sweeper_resends_a_job_whose_message_was_lost(client, app, world, settings, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    world.messages(settings.queue_name("preset")).clear()       # the API died before the message arrived
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "queued"
    consumer = app.state.consumer
    assert consumer.sweep() == 0                                 # too young to be called stuck
    import dataclasses
    consumer.settings = dataclasses.replace(settings, sweep_after_seconds=0.001)
    import time; time.sleep(1.1)                                 # timestamps have 1 s resolution
    assert consumer.sweep() == 1
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


def test_a_duplicate_message_from_the_sweeper_is_skipped(client, app, settings, tokens, drain):
    import dataclasses, time
    job = make_job(client, tokens["alice"]).json()
    consumer = app.state.consumer
    consumer.settings = dataclasses.replace(settings, sweep_after_seconds=0.001)
    time.sleep(1.1)
    assert consumer.sweep() == 1                                 # still in the queue, so now there are two
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    assert app.state.gpu.load_log == ["preset"]
    assert queue_counts(client, tokens["alice"])["preset"] == {"available": 0, "inFlight": 0, "delayed": 0}


# --- the GPU worker is a separate server --------------------------------------------------------------------

def test_jobs_wait_in_the_queue_while_the_gpu_server_is_off(client, app, tokens, drain):
    gpu = app.state.gpu
    gpu.down = True
    job = make_job(client, tokens["alice"]).json()                     # accepted: the queue absorbs it
    assert drain() == 0
    assert gpu.requests == []
    status = client.get("/api/queue", headers=tokens["alice"]).json()
    assert status["gpu"] is False and status["queues"]["preset"]["available"] == 1
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "queued"
    gpu.down = False                                                   # the GPU server comes back
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    assert client.get("/api/queue", headers=tokens["alice"]).json()["gpu"] is True


def test_a_worker_that_fails_mid_job_gets_the_job_retried(client, app, world, settings, tokens, drain):
    gpu = app.state.gpu
    job = make_job(client, tokens["alice"]).json()
    gpu.fail_with = 503                                                # overloaded for one request
    drain()
    again = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert again["state"] == "queued" and again["progress"]["done"] == 0   # not failed, waiting for its retry
    assert drain() == 0                                                # the message is hidden for a while
    world.now += settings.retry_delay_seconds + 1
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


def test_a_connection_lost_mid_job_is_also_retried(client, app, world, settings, tokens, drain):
    gpu = app.state.gpu
    original = gpu.handle

    def drop_once(request):
        if request.url.path == "/v1/synthesize":
            gpu.handle = original
            raise httpx.ReadTimeout("worker died", request=request)
        return original(request)

    gpu.handle = drop_once
    gpu.client = httpx.Client(base_url="http://worker.test", transport=httpx.MockTransport(lambda r: gpu.handle(r)))
    app.state.manager.http = gpu.client
    job = make_job(client, tokens["alice"]).json()
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "queued"
    world.now += settings.retry_delay_seconds + 1
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


def test_a_job_the_worker_refuses_fails_with_its_message(client, app, tokens, drain):
    job = make_job(client, tokens["alice"], text="this will go boom").json()
    drain()
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "fake engine failure" in failed["error"]


def test_a_clone_job_sends_the_reference_clip_with_every_chunk(client, app, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    long_text = " ".join(["This is a fairly long sentence that needs a few chunks."] * 12)
    job = make_job(client, tokens["alice"], kind="clone", voice=voice["id"], text=long_text).json()
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    sent = app.state.gpu.requests
    assert len(sent) >= 2 and all(r["kind"] == "clone" and r["ref_audio"] > 1000 and r["ref_text"] == "hello there"
                                  for r in sent)


def test_a_wrong_worker_token_fails_the_job_with_a_clear_message(settings, world, tokens):
    import dataclasses
    from .conftest import make_app
    bad = dataclasses.replace(settings, worker_token="wrong")
    app = make_app(bad, world)
    app.state.manager.headers = {"Authorization": "Bearer wrong"}
    client = TestClient(app)
    job = make_job(client, tokens["alice"]).json()
    while app.state.consumer.run_once():
        pass
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "WORKER_TOKEN" in failed["error"]
