"""SMQ client, token validation, scheduler and text splitting."""
from __future__ import annotations

import pytest

from app.auth import AuthClient, Unauthorized
from app.scheduler import pick_kind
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


def test_logs_in_again_before_the_token_expires(world, smq):
    smq.send("tts/preset", "a")
    world.now += 3600 - 60  # inside the 5-minute safety margin
    smq.send("tts/preset", "b")
    assert world.logins == 2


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


def test_a_stale_receipt_handle_is_not_found(world, smq):
    smq.send("tts/preset", "job")
    old = smq.receive("tts/preset", 1, 60)[0]["receiptHandle"]
    world.now += 61
    new = smq.receive("tts/preset", 1, 60)[0]["receiptHandle"]
    with pytest.raises(SmqNotFound):
        smq.delete("tts/preset", old)
    smq.delete("tts/preset", new)
    assert smq.counts("tts/preset") == {"available": 0, "inFlight": 0, "delayed": 0}


def test_change_visibility_keeps_a_message_hidden(world, smq):
    smq.send("tts/preset", "job")
    handle = smq.receive("tts/preset", 1, 60)[0]["receiptHandle"]
    world.now += 50
    smq.change_visibility("tts/preset", handle, 60)
    world.now += 50
    assert smq.receive("tts/preset", 1, 60) == []


def test_counts_and_ensure_queue_is_idempotent(world, smq):
    smq.ensure_queue("tts/clone", 60)
    smq.ensure_queue("tts/clone", 60)
    smq.send("tts/clone", "x")
    assert smq.counts("tts/clone")["available"] == 1


def test_an_account_that_needs_mfa_is_refused_clearly(world):
    client = SmqClient("http://auth.test/api", "http://smq.test", "root", "pw", http=world.client)
    with pytest.raises(SmqError, match="MFA"):
        client.send("tts/preset", "x")


def test_wrong_password_is_an_error(world):
    client = SmqClient("http://auth.test/api", "http://smq.test", "tts-backend", "nope", http=world.client)
    with pytest.raises(SmqError, match="login failed"):
        client.send("tts/preset", "x")


# --- token validation ---------------------------------------------------------------------------------------

def test_user_lookups_are_cached_for_the_ttl(world):
    auth = AuthClient("http://auth.test/api", 60, http=world.client, clock=lambda: world.now)
    header = f"Bearer {world.issue_token('alice')}"
    assert auth.current(header).username == "alice"
    auth.current(header)
    assert world.current_calls == 1
    world.now += 61
    auth.current(header)
    assert world.current_calls == 2


def test_bad_or_missing_tokens_are_rejected(world):
    auth = AuthClient("http://auth.test/api", 60, http=world.client, clock=lambda: world.now)
    for header in (None, "", "Basic abc", "Bearer nope"):
        with pytest.raises(Unauthorized):
            auth.current(header)


def test_admin_role_is_recognised(world):
    auth = AuthClient("http://auth.test/api", 60, http=world.client, clock=lambda: world.now)
    assert auth.current(f"Bearer {world.issue_token('root')}").is_admin
    assert not auth.current(f"Bearer {world.issue_token('alice')}").is_admin


# --- scheduler ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("counts, current, streak, expected", [
    ({"preset": 0, "clone": 0}, None, 0, None),
    ({"preset": 2, "clone": 5}, None, 0, "clone"),             # nothing loaded: biggest backlog
    ({"preset": 2, "clone": 5}, "preset", 1, "preset"),        # stay on the loaded model
    ({"preset": 2, "clone": 5}, "preset", 2, "clone"),         # streak used up: switch
    ({"preset": 2, "clone": 0}, "preset", 9, "preset"),        # nothing else waiting: keep going
    ({"preset": 0, "clone": 1}, "preset", 0, "clone"),         # loaded model is idle: switch
])
def test_pick_kind(counts, current, streak, expected):
    assert pick_kind(counts, current, streak, max_streak=2) == expected


# --- text splitting -----------------------------------------------------------------------------------------

def test_short_text_is_one_chunk():
    assert split_text("Hello there.") == ["Hello there."]


def test_chunks_respect_the_limit_and_keep_the_words_in_order():
    text = " ".join(f"Sentence number {i} is here, with a comma, and more words." for i in range(30))
    chunks = split_text(text, max_chars=120)
    assert len(chunks) > 5 and all(len(c) <= 120 for c in chunks)
    assert " ".join(chunks).split() == text.split()


def test_an_overlong_sentence_is_broken_at_commas_then_spaces():
    text = "one, " * 100 + "end."
    chunks = split_text(text, max_chars=50)
    assert all(len(c) <= 50 for c in chunks)
    assert " ".join(chunks).split() == text.split()


def test_blank_text_gives_no_chunks():
    assert split_text("  \n \n ") == []
