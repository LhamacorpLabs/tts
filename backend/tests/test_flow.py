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
    return client.get("/api/queue", headers=headers).json()["queue"]


# --- login --------------------------------------------------------------------------------------------------

def test_requires_a_valid_token(client, tokens):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    me = client.get("/api/me", headers=tokens["alice"]).json()
    assert me["username"] == "alice" and not me["admin"]
    assert client.get("/api/me", headers=tokens["root"]).json()["admin"]
    assert client.get("/api/health").status_code == 200


def test_unverified_email_is_locked_out_until_verified(client, world):
    world.add_user("carol", verified=False)
    headers = {"Authorization": f"Bearer {world.issue_token('carol')}"}
    me = client.get("/api/me", headers=headers).json()
    assert me["username"] == "carol" and me["email_verified"] is False
    for path in ("/api/config", "/api/voices", "/api/jobs", "/api/queue"):
        denied = client.get(path, headers=headers)
        assert denied.status_code == 403 and denied.json()["detail"] == "email_not_verified"
    assert make_job(client, headers).status_code == 403
    world.users["carol"]["verified"] = True            # the link in the email was clicked
    assert client.get("/api/me", headers=headers).json()["email_verified"] is True   # /api/me is never stale
    assert client.get("/api/config", headers=headers).status_code == 200


# --- the main path ------------------------------------------------------------------------------------------

def test_a_preset_job_goes_through_the_queue_and_comes_back_as_audio(client, tokens, drain):
    job = make_job(client, tokens["alice"])
    assert job.status_code == 201 and job.json()["state"] == "queued"
    assert queue_counts(client, tokens["alice"])["available"] == 1

    drain()

    done = client.get(f"/api/jobs/{job.json()['id']}", headers=tokens["alice"]).json()
    assert done["state"] == "done" and done["duration_seconds"] > 0.5
    assert done["progress"]["done"] == done["progress"]["total"] >= 1
    audio = client.get(done["audio_url"], headers=tokens["alice"])
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav"
    assert audio.content[:4] == b"RIFF"
    mp3 = client.get(done["audio_url"] + "?format=mp3", headers=tokens["alice"])
    assert mp3.status_code == 200 and mp3.headers["content-type"] == "audio/mpeg" and len(mp3.content) > 100
    assert queue_counts(client, tokens["alice"]) == {"available": 0, "inFlight": 0, "delayed": 0}


def test_cancelling_a_queued_job_skips_it_without_loading_a_model(client, app, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    cancelled = client.post(f"/api/jobs/{job['id']}/cancel", headers=tokens["alice"])
    assert cancelled.json()["state"] == "cancelled"
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "cancelled"
    assert app.state.gpu.load_log == []
    assert queue_counts(client, tokens["alice"]) == {"available": 0, "inFlight": 0, "delayed": 0}
    assert client.post(f"/api/jobs/{job['id']}/cancel", headers=tokens["alice"]).status_code == 409


# --- redelivery ---------------------------------------------------------------------------------------------

def test_a_job_left_running_by_a_dead_consumer_is_picked_up_again(client, app, world, settings, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    app.state.smq.receive(settings.queue, 1, 60)       # a consumer takes the message...
    app.state.store.claim(job["id"], "dead-instance")                  # ...marks the job running, then dies
    assert drain() == 0                                                # still hidden
    world.now += 61
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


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


def test_exporting_voices_gives_wav_and_transcript_pairs_to_the_owner_only(client, tokens):
    import io, zipfile
    one = add_voice(client, tokens["alice"], name="A/B voice").json()
    add_voice(client, tokens["alice"], name="A/B voice")  # same name: must not collide
    add_voice(client, tokens["bob"], name="Bobs")

    single = client.get(f"/api/voices/{one['id']}/export", headers=tokens["alice"])
    assert single.status_code == 200 and single.headers["content-type"] == "application/zip"
    names = zipfile.ZipFile(io.BytesIO(single.content)).namelist()
    assert names == ["A_B voice.wav", "A_B voice.txt"]
    assert zipfile.ZipFile(io.BytesIO(single.content)).read("A_B voice.txt") == b"hello there"

    bulk = zipfile.ZipFile(io.BytesIO(client.get("/api/voices/export", headers=tokens["alice"]).content))
    assert sorted(bulk.namelist()) == ["A_B voice-2.txt", "A_B voice-2.wav", "A_B voice.txt", "A_B voice.wav"]

    assert client.get(f"/api/voices/{one['id']}/export", headers=tokens["bob"]).status_code == 404
    assert client.get(f"/api/voices/{one['id']}/export", headers=tokens["root"]).status_code == 404  # not admins
    assert client.get("/api/voices/export").status_code == 401


def test_renaming_a_voice_updates_its_job_labels(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    job = make_job(client, tokens["alice"], kind="clone", voice=voice["id"]).json()
    url = f"/api/voices/{voice['id']}"

    assert client.patch(url, json={"name": "New"}, headers=tokens["bob"]).status_code == 404
    assert client.patch(url, json={"name": "New"}, headers=tokens["root"]).status_code == 404
    assert client.patch(url, json={"name": "  "}, headers=tokens["alice"]).status_code == 422
    assert client.patch(url, json={"name": "x" * 61}, headers=tokens["alice"]).status_code == 422

    res = client.patch(url, json={"name": " Narrator "}, headers=tokens["alice"])
    assert res.status_code == 200 and res.json()["name"] == "Narrator"
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["voice_label"] == "Narrator"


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

def test_a_user_cannot_queue_more_than_the_limit(settings, world, tokens):
    limited = TestClient(with_settings(settings, world, max_queued_per_user=2))
    statuses = [make_job(limited, tokens["alice"]).status_code for _ in range(3)]
    assert statuses == [201, 201, 429]
    assert make_job(limited, tokens["bob"]).status_code == 201  # the limit is per user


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


def test_an_effects_clip_is_a_finished_job_of_its_own(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    original = client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content
    made = client.post(f"/api/jobs/{job_id}/effects-clip", json={"speed": 2.0}, headers=tokens["alice"])
    assert made.status_code == 201
    clip = made.json()
    source = client.get(f"/api/jobs/{job_id}", headers=tokens["alice"]).json()
    assert clip["id"] != job_id and clip["state"] == "done"
    assert (clip["text"], clip["voice_label"], clip["language"]) == (source["text"], source["voice_label"], source["language"])
    audio = client.get(f"/api/jobs/{clip['id']}/audio", headers=tokens["alice"]).content
    assert wav_info(audio).duration < wav_info(original).duration * 0.6           # the speed change is baked in
    assert clip["duration_seconds"] == wav_info(audio).duration or abs(clip["duration_seconds"] - wav_info(audio).duration) < 0.01
    assert client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).content == original
    ids = [j["id"] for j in client.get("/api/jobs", headers=tokens["alice"]).json()]
    assert clip["id"] in ids


def test_an_effects_clip_needs_an_effect_and_belongs_to_the_owner(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    assert client.post(f"/api/jobs/{job_id}/effects-clip", json={}, headers=tokens["alice"]).status_code == 422
    assert client.post(f"/api/jobs/{job_id}/effects-clip", json={"speed": 2.0}, headers=tokens["bob"]).status_code == 404


def test_an_effects_clip_uses_no_job_slot_and_can_be_deleted(client, tokens, drain):
    job_id = finished_job(client, tokens, drain)
    clip = client.post(f"/api/jobs/{job_id}/effects-clip", json={"pitch": -3}, headers=tokens["alice"]).json()
    assert client.get("/api/jobs?state=active", headers=tokens["alice"]).json() == []
    assert client.delete(f"/api/jobs/{clip['id']}", headers=tokens["alice"]).status_code in (200, 204)
    assert client.get(f"/api/jobs/{job_id}/audio", headers=tokens["alice"]).status_code == 200   # the original is unaffected


# --- sweeper ------------------------------------------------------------------------------------------------

def test_the_sweeper_resends_a_job_whose_message_was_lost(client, app, world, settings, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    world.messages(settings.queue).clear()       # the API died before the message arrived
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "queued"
    consumer = app.state.pool.consumers[0]
    assert consumer.sweep() == 0                                 # too young to be called stuck
    import dataclasses
    consumer.settings = dataclasses.replace(settings, sweep_after_seconds=0.001)
    import time; time.sleep(1.1)                                 # timestamps have 1 s resolution
    assert consumer.sweep() == 1
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


# --- the GPU worker is a separate server --------------------------------------------------------------------

def test_jobs_wait_in_the_queue_while_the_gpu_server_is_off(client, app, tokens, drain):
    gpu = app.state.gpu
    gpu.down = True
    job = make_job(client, tokens["alice"]).json()                     # accepted: the queue absorbs it
    assert drain() == 0
    assert gpu.requests == []
    status = client.get("/api/queue", headers=tokens["alice"]).json()
    assert status["gpu"] is False and status["queue"]["available"] == 1
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "queued"
    gpu.down = False                                                   # the GPU server comes back
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    assert client.get("/api/queue", headers=tokens["alice"]).json()["gpu"] is True


def test_a_worker_that_fails_mid_job_fails_the_job_and_the_person_can_retry_it(client, app, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    app.state.gpu.fail_with = 504                                      # e.g. the worker gave up on a stuck synthesis
    drain()
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "worker trouble" in failed["error"]      # the worker's own explanation
    assert queue_counts(client, tokens["alice"]) == {"available": 0, "inFlight": 0, "delayed": 0}   # nothing left to redeliver
    assert client.post(f"/api/jobs/{job['id']}/retry", headers=tokens["bob"]).status_code == 404    # not someone else's
    retried = client.post(f"/api/jobs/{job['id']}/retry", headers=tokens["alice"])
    assert retried.status_code == 200 and retried.json()["state"] == "queued" and retried.json()["error"] is None
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    assert client.post(f"/api/jobs/{job['id']}/retry", headers=tokens["alice"]).status_code == 409   # it is done now


def test_the_watchdog_fails_jobs_that_wait_or_run_too_long(client, app, settings, tokens):
    from datetime import datetime, timedelta, timezone
    from app.watchdog import reap
    store = app.state.store
    waiting = make_job(client, tokens["alice"]).json()
    running = make_job(client, tokens["alice"]).json()
    store.claim(running["id"], "some-instance")
    assert reap(store, settings) == 0                                  # both are young
    later = datetime.now(timezone.utc) + timedelta(hours=2)
    assert reap(store, settings, later) == 2
    for job, word in ((waiting, "waited"), (running, "ran")):
        failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
        assert failed["state"] == "failed" and word in failed["error"] and "Retry" in failed["error"]


def test_a_job_the_worker_refuses_fails_with_its_message(client, app, tokens, drain):
    job = make_job(client, tokens["alice"], text="this will go boom").json()
    drain()
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "fake engine failure" in failed["error"]




def test_a_clone_job_goes_through_the_worker(client, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    job = make_job(client, tokens["alice"], kind="clone", voice=voice["id"]).json()
    drain()
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"


def test_a_new_job_starts_at_once_even_when_the_idle_consumer_polls_slowly(settings, world, tokens):
    import threading
    import time
    app = with_settings(settings, world, poll_interval=30.0, poll_max_interval=30.0)
    stop = threading.Event()
    thread = threading.Thread(target=app.state.pool.consumers[0].run_forever, args=(stop,))
    thread.start()
    try:
        time.sleep(0.3)                                    # the consumer is now waiting out a 30 s delay
        client = TestClient(app)
        job = make_job(client, tokens["alice"]).json()
        state = "queued"
        for _ in range(40):
            state = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"]
            if state == "done":
                break
            time.sleep(0.1)
        assert state == "done"
    finally:
        stop.set()
        app.state.pool.wake()
        thread.join(timeout=5)


# --- waveform peaks -----------------------------------------------------------------------------------------

def test_finished_jobs_and_new_voices_carry_waveform_peaks(client, tokens, drain):
    job = make_job(client, tokens["alice"]).json()
    assert "peaks" not in client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    drain()
    peaks = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["peaks"]
    assert len(peaks) == 64 and max(peaks) == 100 and min(peaks) >= 0

    voice = add_voice(client, tokens["alice"]).json()
    assert len(voice["peaks"]) == 64 and max(voice["peaks"]) == 100
    assert client.get("/api/voices", headers=tokens["alice"]).json()["clones"][0]["peaks"] == voice["peaks"]


def test_rows_from_before_peaks_existed_are_filled_in_when_first_listed(client, app, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    import sqlite3
    with sqlite3.connect(app.state.store.path) as conn:
        conn.execute("UPDATE voices SET peaks=NULL WHERE id=?", (voice["id"],))
    listed = client.get("/api/voices", headers=tokens["alice"]).json()["clones"][0]
    assert listed["peaks"] == voice["peaks"]
    assert app.state.store.get_voice(voice["id"])["peaks"] is not None


def test_favoriting_a_job_marks_it_and_filters_the_list_for_its_owner_only(client, tokens, drain):
    first = make_job(client, tokens["alice"]).json()["id"]
    second = make_job(client, tokens["alice"]).json()["id"]
    drain()

    assert client.get(f"/api/jobs/{first}", headers=tokens["alice"]).json()["favorite"] is False
    assert client.put(f"/api/jobs/{first}/favorite", headers=tokens["bob"]).status_code == 404
    assert client.put(f"/api/jobs/{first}/favorite", headers=tokens["alice"]).json()["favorite"] is True

    favorites = client.get("/api/jobs?favorite=true", headers=tokens["alice"]).json()
    assert [j["id"] for j in favorites] == [first]
    assert {j["id"] for j in client.get("/api/jobs", headers=tokens["alice"]).json()} == {first, second}

    assert client.delete(f"/api/jobs/{first}/favorite", headers=tokens["alice"]).json()["favorite"] is False
    assert client.get("/api/jobs?favorite=true", headers=tokens["alice"]).json() == []


def test_job_list_pages_and_filters_by_state_and_search(client, tokens, drain):
    for i in range(3):
        assert make_job(client, tokens["alice"], text=f"Line number {i}").status_code == 201
    everything = client.get("/api/jobs", headers=tokens["alice"]).json()
    assert client.get("/api/jobs?limit=2", headers=tokens["alice"]).headers["X-Total-Count"] == "3"
    assert [j["id"] for j in client.get("/api/jobs?limit=2&offset=0", headers=tokens["alice"]).json()] == [j["id"] for j in everything[:2]]
    assert [j["id"] for j in client.get("/api/jobs?limit=2&offset=2", headers=tokens["alice"]).json()] == [j["id"] for j in everything[2:]]
    assert len(client.get("/api/jobs?state=active", headers=tokens["alice"]).json()) == 3
    drain()
    assert client.get("/api/jobs?state=active", headers=tokens["alice"]).json() == []
    assert len(client.get("/api/jobs?state=done", headers=tokens["alice"]).json()) == 3
    assert [j["text"] for j in client.get("/api/jobs?q=number%202", headers=tokens["alice"]).json()] == ["Line number 2"]
    assert client.get("/api/jobs?q=number&limit=1", headers=tokens["alice"]).headers["X-Total-Count"] == "3"
    assert client.get("/api/jobs?q=%25", headers=tokens["alice"]).json() == []   # a literal percent sign, not a wildcard
    assert client.get("/api/jobs?state=bogus", headers=tokens["alice"]).status_code == 422


# --- suggested transcript -------------------------------------------------------------------------------------

def ask_transcript(client, headers, data=None, seconds=3.0):
    return client.post("/api/voices/transcribe", headers=headers,
                       files={"file": ("ref.wav", data or wav_bytes(seconds), "audio/wav")})


def test_a_transcript_waits_in_the_job_queue_and_is_not_saved_as_a_voice(client, app, tokens, drain):
    gpu = app.state.gpu
    job = make_job(client, tokens["alice"]).json()
    res = ask_transcript(client, tokens["alice"])
    assert res.status_code == 202 and res.json()["state"] == "queued"          # answered at once: it is queued
    assert queue_counts(client, tokens["alice"])["available"] == 2             # in the same queue as the job
    assert gpu.transcriptions == 0
    drain()
    assert [r.get("text") for r in gpu.requests if "text" in r] and gpu.transcriptions == 1
    assert client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()["state"] == "done"
    done = client.get(f"/api/voices/transcribe/{res.json()['id']}", headers=tokens["alice"]).json()
    assert done["state"] == "done" and done["text"] == "hello there"
    assert client.get("/api/voices", headers=tokens["alice"]).json()["clones"] == []   # only a suggestion
    assert not list((app.state.settings.data_dir / "transcriptions").glob("*.wav"))   # the clip is not kept


def test_jobs_and_transcripts_run_in_the_order_they_were_queued(client, app, tokens, world):
    first = ask_transcript(client, tokens["alice"]).json()
    make_job(client, tokens["bob"])
    consumer = app.state.pool.consumers[0]
    assert consumer.run_once()                                                 # one message at a time per GPU
    assert client.get(f"/api/voices/transcribe/{first['id']}", headers=tokens["alice"]).json()["state"] == "done"
    assert app.state.gpu.requests == []                                        # the job has not started yet


def test_a_transcript_is_private_to_whoever_asked_for_it(client, tokens):
    res = ask_transcript(client, tokens["alice"]).json()
    assert client.get(f"/api/voices/transcribe/{res['id']}", headers=tokens["bob"]).status_code == 404
    assert client.get(f"/api/voices/transcribe/{res['id']}").status_code == 401


def test_asking_for_a_transcript_needs_login_and_a_sensible_clip(client, tokens):
    assert client.post("/api/voices/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}).status_code == 401
    assert ask_transcript(client, tokens["alice"], data=b"not audio").status_code == 422
    assert ask_transcript(client, tokens["alice"], seconds=60).status_code == 422


def test_only_a_few_transcripts_can_wait_at_once(client, tokens, drain):
    assert [ask_transcript(client, tokens["alice"]).status_code for _ in range(4)] == [202, 202, 202, 429]
    assert ask_transcript(client, tokens["bob"]).status_code == 202            # the limit is per person
    drain()
    assert ask_transcript(client, tokens["alice"]).status_code == 202


def test_a_transcription_failure_is_reported_and_the_clip_removed(client, app, tokens, drain):
    app.state.gpu.transcribe_fails = True
    row = ask_transcript(client, tokens["alice"]).json()
    drain()
    failed = client.get(f"/api/voices/transcribe/{row['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "whisper broke" in failed["error"]
    assert not list((app.state.settings.data_dir / "transcriptions").glob("*.wav"))


def test_a_transcript_nobody_served_is_failed_by_the_watchdog(client, app, tokens):
    from datetime import datetime, timedelta, timezone
    from app.watchdog import reap
    row = ask_transcript(client, tokens["alice"]).json()
    reap(app.state.store, app.state.settings, now=datetime.now(timezone.utc) + timedelta(minutes=11))
    assert client.get(f"/api/voices/transcribe/{row['id']}", headers=tokens["alice"]).json()["state"] == "failed"


def test_a_transcription_that_times_out_fails_with_the_reason(client, app, tokens, drain):
    import httpx
    gpu = app.state.gpu
    original = gpu.handle
    gpu.handle = lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("slow", request=request)) \
        if request.url.path == "/v1/transcribe" else original(request)
    gpu.client = httpx.Client(base_url="http://worker.test", transport=httpx.MockTransport(gpu.handle))
    for consumer in app.state.pool.consumers:
        consumer.manager.http = gpu.client
    row = ask_transcript(client, tokens["alice"]).json()
    drain()
    failed = client.get(f"/api/voices/transcribe/{row['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "did not answer the transcription in time" in failed["error"]


def test_text_limit_depends_on_role(client, tokens):
    def post(user, n):
        return make_job(client, tokens[user], text="a" * n)

    assert post("alice", 300).status_code == 201
    r = post("alice", 301)
    assert r.status_code == 422 and "300" in r.json()["detail"]
    for user in ("tester", "mod", "root"):
        assert post(user, 500).status_code == 201
        assert post(user, 501).status_code == 422
    assert client.get("/api/config", headers=tokens["alice"]).json()["max_text_chars"] == 300
    assert client.get("/api/config", headers=tokens["tester"]).json()["max_text_chars"] == 500
