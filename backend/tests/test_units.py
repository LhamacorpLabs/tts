"""SMQ client and text splitting."""
from __future__ import annotations

import pytest

from app.auth import AuthClient, Unauthorized
from app.smq import SmqClient, SmqError, SmqNotFound
from app.text import split_text

from .fakes import FakeWorld


@pytest.fixture
def smq(world: FakeWorld) -> SmqClient:
    client = SmqClient("http://auth.test/api", "http://smq.test", "tts-backend", "pw", http=world.client,
                       clock=lambda: world.now)
    client.ensure_queue("tts/preset", 60)
    return client


# --- SMQ client ---------------------------------------------------------------------------------------------

def test_logs_in_once_and_reuses_the_token(world, smq):
    smq.send("tts/preset", "a")
    smq.send("tts/preset", "b")
    assert world.logins == 1


def test_logs_in_again_when_the_token_is_rejected(world, smq):
    smq.send("tts/preset", "a")
    world.tokens.clear()  # the server forgot us
    smq.send("tts/preset", "b")
    assert world.logins == 2 and len(world.messages("tts/preset")) == 2


def test_received_messages_are_hidden_until_the_visibility_timeout(world, smq):
    smq.send("tts/preset", "job")
    first = smq.receive("tts/preset", 1, 60)
    assert [m["body"] for m in first] == ["job"] and first[0]["receiveCount"] == 1
    assert smq.receive("tts/preset", 1, 60) == []
    world.now += 61
    again = smq.receive("tts/preset", 1, 60)
    assert again[0]["receiveCount"] == 2


# --- token validation ---------------------------------------------------------------------------------------

# --- text splitting -----------------------------------------------------------------------------------------

def test_chunks_respect_the_limit_and_keep_the_words_in_order():
    text = " ".join(f"Sentence number {i} is here, with a comma, and more words." for i in range(30))
    chunks = split_text(text, max_chars=120)
    assert len(chunks) > 5 and all(len(c) <= 120 for c in chunks)
    assert " ".join(chunks).split() == text.split()




def test_secrets_come_from_the_secrets_folder_or_files(tmp_path, monkeypatch):
    from app.config import Settings
    folder = tmp_path / "run-secrets"
    folder.mkdir()
    (folder / "iam_key").write_text("tts-backend\n")        # the names an existing stack already has
    (folder / "iam_secret").write_text("s3cret\n")
    (tmp_path / "token").write_text("worker-token\n")
    for name, value in {"AUTH_API": "http://a/api", "SMQ_API": "http://q", "WORKER_URL": "http://w",
                        "SECRETS_DIR": str(folder), "WORKER_TOKEN_FILE": str(tmp_path / "token")}.items():
        monkeypatch.setenv(name, value)
    for name in ("SMQ_USERNAME", "SMQ_PASSWORD", "WORKER_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    settings = Settings.from_env()
    assert (settings.smq_username, settings.smq_password, settings.worker_token) == ("tts-backend", "s3cret", "worker-token")


def test_the_database_defaults_to_the_nfs_safe_journal_and_converts_an_old_wal_file(tmp_path):
    import sqlite3
    from app.db import Store
    path = tmp_path / "db" / "tts.db"
    Store(path, "WAL")                                              # a database left in WAL mode by an older version
    def mode():
        conn = sqlite3.connect(path)
        try:
            return conn.execute("PRAGMA journal_mode").fetchone()[0]
        finally:
            conn.close()
    assert mode() == "wal"
    store = Store(path)                                             # default: converted for network shares
    assert mode() == "delete"
    assert store.list_jobs(None, 10, 0) == []
    with pytest.raises(ValueError):
        Store(tmp_path / "x.db", "MEMORY")


def test_peaks_are_the_loudest_sample_per_slice_scaled_to_100():
    import numpy as np
    from app.peaks import compute_peaks
    audio = np.zeros(640, dtype=np.float32)
    audio[5], audio[70], audio[200] = 0.25, -0.5, 0.1
    peaks = compute_peaks(audio)
    assert len(peaks) == 64 and peaks[0] == 50 and peaks[7] == 100 and peaks[20] == 20 and sum(peaks) == 170
    assert compute_peaks(np.zeros(100)) == [0] * 64 and compute_peaks(np.zeros(0)) == [0] * 64


def test_jobs_list_newest_first_even_within_one_second_and_next_to_old_second_resolution_rows(tmp_path):
    from app.db import Store

    store = Store(tmp_path / "t.db")

    def make(text):
        return store.create_job(owner_id="o", owner_name="o", kind="preset", voice="aiden", voice_label="aiden",
                                text=text, language="en", instruct=None)

    old = make("old")
    with store._connect() as conn:  # a row written before timestamps had microseconds
        conn.execute("UPDATE jobs SET created_at='2000-01-01T00:00:00+00:00' WHERE id=?", (old["id"],))
    ids = [make(str(i))["id"] for i in range(20)]  # created in a tight loop, many in the same second

    listed = [j["id"] for j in store.list_jobs("o", 50, 0)]
    assert listed[-1] == old["id"]
    assert listed[:-1] == ids[::-1]
    assert [j["id"] for j in store.list_jobs("o", 5, 5)] == listed[5:10]  # paging neither skips nor repeats
