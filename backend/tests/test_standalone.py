"""Standalone mode through the HTTP API: no auth-service, no SMQ, no image service."""
from __future__ import annotations

import dataclasses
import re

import pytest
from fastapi.testclient import TestClient

from app.accounts import LOCK_SECONDS, MAX_FAILURES, Accounts
from app.config import Settings
from app.dbqueue import DbQueue
from app.main import create_app
from app.remote import RemoteManager
from app.smq import SmqError

from .conftest import CATALOG, wav_bytes
from .fakes import FakeWorker

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 16


@pytest.fixture
def standalone(tmp_path) -> Settings:
    return Settings(auth_api="", smq_api="", smq_username="", smq_password="", app_mode="standalone", img_api="",
                    admin_username="demo", admin_password="demo", data_dir=tmp_path, catalog_path=CATALOG,
                    worker_url="http://gpu-1:9000", worker_token=FakeWorker.TOKEN, poll_interval=0.0)


def make(settings: Settings):
    import yaml
    catalog, gpu = yaml.safe_load(CATALOG.read_text()), FakeWorker()
    app = create_app(settings, start_consumer=False, manager_factory=lambda row: RemoteManager(
        catalog, row["url"], row["token"], http=gpu.client, health_ttl=0))
    return app, TestClient(app)


@pytest.fixture
def site(standalone):
    return make(standalone)


def sign_in(client: TestClient, username: str, password: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


def new_user(client, admin, name="alice", role="USER") -> dict[str, str]:
    res = client.post("/api/admin/users", headers=admin, json={"username": name, "password": "password-1", "role": role})
    assert res.status_code == 201, res.text
    return sign_in(client, name, "password-1")


def drain(app) -> None:
    for _ in range(20):
        if not any([c.run_once() for c in app.state.pool.consumers]):
            return
    raise AssertionError("consumer did not settle")


def test_a_job_runs_without_external_services(site):
    app, client = site
    assert client.get("/api/mode").json() == {"mode": "standalone", "setup": False}
    admin = sign_in(client, "demo", "demo")
    alice = new_user(client, admin)
    job = client.post("/api/jobs", headers=alice, json={"kind": "preset", "voice": "aiden", "text": "Hello"}).json()
    assert client.get("/api/queue", headers=alice).json()["queue"]["available"] == 1
    drain(app)
    assert client.get(f"/api/jobs/{job['id']}", headers=alice).json()["state"] == "done"
    assert client.get("/api/queue", headers=alice).json()["queue"] == {"available": 0, "inFlight": 0, "delayed": 0}
    transcription = client.post("/api/voices/transcribe", headers=alice, files={"file": ("a.wav", wav_bytes())}).json()
    drain(app)
    assert client.get(f"/api/voices/transcribe/{transcription['id']}", headers=alice).json()["text"] == "hello there"


def test_voice_pictures_are_kept_locally_and_removed_with_the_voice(site, standalone):
    _app, client = site
    admin = sign_in(client, "demo", "demo")
    voice = client.post("/api/voices", headers=admin, data={"name": "Me", "transcript": "hi", "consent": "true"},
                        files={"file": ("a.wav", wav_bytes())}).json()
    url = f"/api/voices/{voice['id']}/image"
    bad = client.put(url, headers=admin, files={"file": ("x.png", b"<svg/>", "image/png")})
    assert bad.status_code == 422
    picture = client.put(url, headers=admin, files={"file": ("x.png", PNG, "image/png")}).json()["image_url"]
    got = client.get(picture)
    assert got.content == PNG and got.headers["content-type"] == "image/png"
    assert client.get("/api/images/..%2Ftts.db").status_code == 404
    assert client.delete(f"/api/voices/{voice['id']}", headers=admin).status_code == 204
    assert client.get(picture).status_code == 404


def test_sign_in_sign_out_and_lockout(site):
    app, client = site
    assert client.post("/api/auth/login", json={"username": "demo", "password": "nope"}).status_code == 401
    admin = sign_in(client, "DEMO", "demo")
    assert client.get("/api/me", headers=admin).json()["username"] == "demo"
    assert client.post("/api/auth/logout", headers=admin).status_code == 204
    assert client.get("/api/me", headers=admin).status_code == 401
    for _ in range(MAX_FAILURES):
        assert client.post("/api/auth/login", json={"username": "demo", "password": "nope"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "demo", "password": "demo"}).status_code == 429


def test_lockout_ends_and_sessions_expire(tmp_path):
    now = [1000.0]
    accounts = Accounts(tmp_path / "a.db", session_seconds=60, clock=lambda: now[0])
    accounts.bootstrap("demo", "demo")
    token = accounts.sign_in("demo", "demo")["token"]
    for _ in range(MAX_FAILURES):
        with pytest.raises(Exception):
            accounts.sign_in("demo", "nope")
    now[0] += LOCK_SECONDS
    assert accounts.sign_in("demo", "demo")
    assert accounts.user_for_token(token) is None


def test_only_admins_manage_users_and_disabling_signs_out(site):
    _app, client = site
    admin = sign_in(client, "demo", "demo")
    alice = new_user(client, admin)
    moderator = new_user(client, admin, "mod", "MODERATOR")
    for who in (alice, moderator):
        assert client.get("/api/admin/users", headers=who).status_code == 403
    users = {u["username"]: u for u in client.get("/api/admin/users", headers=admin).json()}
    assert client.post("/api/admin/users", headers=admin,
                       json={"username": "Alice", "password": "password-1"}).status_code == 409
    assert client.post("/api/admin/users", headers=admin, json={"username": "bob", "password": "short"}).status_code == 422
    assert client.patch(f"/api/admin/users/{users['demo']['id']}", headers=admin, json={"disabled": True}).status_code == 422
    assert client.patch(f"/api/admin/users/{users['alice']['id']}", headers=admin, json={"disabled": True}).status_code == 200
    assert client.get("/api/me", headers=alice).status_code == 401
    assert client.post("/api/auth/login", json={"username": "alice", "password": "password-1"}).status_code == 401


def test_changing_the_password_signs_out_other_sessions(site):
    _app, client = site
    alice = new_user(client, sign_in(client, "demo", "demo"))
    elsewhere = sign_in(client, "alice", "password-1")
    change = {"current_password": "wrong", "new_password": "password-2"}
    assert client.post("/api/account/password", headers=alice, json=change).status_code == 403
    change["current_password"] = "password-1"
    assert client.post("/api/account/password", headers=alice, json=change).status_code == 204
    assert client.get("/api/me", headers=alice).status_code == 200
    assert client.get("/api/me", headers=elsewhere).status_code == 401
    sign_in(client, "alice", "password-2")


def test_profile_and_avatar(site):
    _app, client = site
    admin = sign_in(client, "demo", "demo")
    assert client.patch("/api/account", headers=admin, json={"display_name": "  Dana "}).json()["displayName"] == "Dana"
    assert client.get("/api/account/avatar", headers=admin).status_code == 404
    saved = client.put("/api/account/avatar", headers=admin, files={"file": ("a.png", PNG, "image/png")}).json()
    assert saved["avatarUpdatedAt"]
    assert client.get("/api/account/avatar", headers=admin).content == PNG
    assert client.delete("/api/account/avatar", headers=admin).json()["avatarUpdatedAt"] is None


def test_setup_wizard_creates_the_first_admin_once(standalone, caplog):
    _app, client = make(dataclasses.replace(standalone, admin_password=""))
    assert client.get("/api/mode").json()["setup"] is True
    code = re.search(r"setup code: ([0-9a-f-]+)", caplog.text).group(1)
    body = {"code": "wrong-é", "username": "demo", "password": "password-1"}
    assert client.post("/api/auth/setup", json=body).status_code == 403
    body["code"] = f"  {code.upper()} "
    assert client.post("/api/auth/setup", json={**body, "password": "short"}).status_code == 422
    done = client.post("/api/auth/setup", json=body)
    assert done.status_code == 201 and done.json()["roles"] == ["ADMIN"]
    assert client.get("/api/me", headers={"Authorization": f"Bearer {done.json()['token']}"}).status_code == 200
    assert client.get("/api/mode").json()["setup"] is False
    assert client.post("/api/auth/setup", json={**body, "username": "other"}).status_code == 409


def test_no_setup_when_the_admin_comes_from_the_settings(site):
    _app, client = site
    assert client.get("/api/mode").json()["setup"] is False
    body = {"code": "", "username": "other", "password": "password-1"}
    assert client.post("/api/auth/setup", json=body).status_code == 409


def test_queue_redelivers_what_was_not_deleted(tmp_path):
    now = [1000.0]
    queue = DbQueue(tmp_path / "q.db", clock=lambda: now[0])
    queue.ensure_queue("q", 60)
    queue.send("q", "one")
    first = queue.receive("q", 1, 60)[0]
    assert queue.receive("q", 1, 60) == []
    now[0] += 61
    again = queue.receive("q", 1, 60)[0]
    assert (again["body"], again["receiveCount"]) == ("one", 2)
    with pytest.raises(SmqError):
        queue.delete("q", first["receiptHandle"])   # stale
    queue.delete("q", again["receiptHandle"])
    now[0] += 61
    assert queue.receive("q", 1, 60) == []


def test_external_mode_has_no_local_accounts(client):
    assert client.get("/api/mode").json() == {"mode": "external"}
    assert client.post("/api/auth/login", json={"username": "a", "password": "b"}).status_code == 404
    assert client.get("/api/admin/users").status_code == 404


def test_settings_by_mode(monkeypatch, tmp_path):
    for name in ("APP_MODE", "AUTH_API", "SMQ_API", "SMQ_USERNAME", "SMQ_PASSWORD"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("SECRETS_DIR", str(tmp_path))
    with pytest.raises(RuntimeError, match="APP_MODE=standalone"):
        Settings.from_env()
    monkeypatch.setenv("APP_MODE", "standalone")
    monkeypatch.setenv("IMG_API", "https://ignored.example")
    settings = Settings.from_env()
    assert settings.standalone and settings.img_api == ""
    monkeypatch.setenv("APP_MODE", "both")
    with pytest.raises(RuntimeError, match="APP_MODE must be"):
        Settings.from_env()
