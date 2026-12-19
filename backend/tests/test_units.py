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




def test_secrets_can_come_from_files(tmp_path, monkeypatch):
    from app.config import Settings
    (tmp_path / "key").write_text("tts-backend\n")
    (tmp_path / "secret").write_text("s3cret\n")
    for name, value in {"AUTH_API": "http://a/api", "SMQ_API": "http://q", "WORKER_URL": "http://w", "WORKER_TOKEN": "t",
                        "SMQ_USERNAME_FILE": str(tmp_path / "key"), "SMQ_PASSWORD_FILE": str(tmp_path / "secret")}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("SMQ_USERNAME", raising=False)
    monkeypatch.delenv("SMQ_PASSWORD", raising=False)
    settings = Settings.from_env()
    assert (settings.smq_username, settings.smq_password) == ("tts-backend", "s3cret")
