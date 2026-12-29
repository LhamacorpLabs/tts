"""The job_voices index behind the "uses" counter."""
import json

from app.db import Store


def add(store, kind="clone", voice="v1", script=None):
    return store.create_job(owner_id="u", owner_name="u", kind=kind, voice=voice, voice_label="x", text="hi",
                            language="English", instruct=None, script=script)["id"]


def conversation(*voices):
    return json.dumps({"gap": 0.4, "lines": [{"kind": k, "voice": v, "label": v, "text": "hi"} for k, v in voices]})


def test_counts_each_job_once_per_voice_and_forgets_deleted_jobs(tmp_path):
    store = Store(tmp_path / "tts.db")
    single = add(store)
    talk = add(store, "conversation", "", conversation(("clone", "v1"), ("clone", "v1"), ("clone", "v2"), ("preset", "v3")))
    add(store, "preset", "v1")
    assert store.voice_uses(["v1", "v2", "v3"]) == {"v1": 2, "v2": 1}
    for job_id in (single, talk):
        store.cancel(job_id)
        store.trash_job(job_id)
    assert store.voice_uses(["v1", "v2"]) == {}                 # in the Trash already stops counting
    for job_id in (single, talk):
        store.delete_job(job_id)
    assert store.voice_uses(["v1", "v2"]) == {}


def test_jobs_from_before_the_index_are_counted(tmp_path):
    store = Store(tmp_path / "tts.db")
    add(store)
    add(store, "conversation", "", conversation(("clone", "v2")))
    store._exec("DROP TRIGGER job_voices_add")
    store._exec("DROP TRIGGER job_voices_remove")
    store._exec("DROP TABLE job_voices")
    assert Store(tmp_path / "tts.db").voice_uses(["v1", "v2"]) == {"v1": 1, "v2": 1}
