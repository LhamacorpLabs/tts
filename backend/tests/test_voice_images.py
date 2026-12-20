from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from app.images import ImageClient
from app.main import create_app

from .conftest import make_app
from .test_library import add_voice, share

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def img_client(log: list, status: int = 200):
    def handle(request: httpx.Request) -> httpx.Response:
        log.append((request.method, request.url.path, request.headers.get("authorization")))
        if request.url.path == "/api/collections":
            return httpx.Response(200, json=[]) if request.method == "GET" else httpx.Response(201, json={"id": "col-1"})
        return httpx.Response(status, json={"id": "img-1"})
    return ImageClient("http://img.test", httpx.Client(transport=httpx.MockTransport(handle)))


def client_with(settings, world, images, tokens_for=("alice", "bob")):
    app = make_app(settings, world)
    # swap the client the routes close over by rebuilding the app around it
    from app.auth import AuthClient
    auth = AuthClient(settings.auth_api, settings.token_cache_seconds, http=world.client, clock=lambda: world.now)
    app = create_app(settings, smq=app.state.smq, auth=auth, manager_factory=app.state.manager_factory,
                     start_consumer=False, images=images)
    return TestClient(app), {n: {"Authorization": f"Bearer {world.issue_token(n)}"} for n in tokens_for}


def upload(client, headers, voice_id, data=PNG, content_type="image/png"):
    return client.put(f"/api/voices/{voice_id}/image", headers=headers, files={"file": ("pic.png", data, content_type)})


def test_the_owner_can_set_and_remove_a_picture(settings, world):
    log: list = []
    client, tokens = client_with(settings, world, img_client(log))
    voice = add_voice(client, tokens["alice"]).json()
    assert voice["image_url"] is None
    got = upload(client, tokens["alice"], voice["id"])
    assert got.status_code == 200 and got.json()["image_url"] == "http://img.test/img-1/thumb"
    assert ("POST", "/api/images", tokens["alice"]["Authorization"]) in log      # uploaded with the user's own token
    assert client.get("/api/voices", headers=tokens["alice"]).json()["clones"][0]["image_url"].endswith("/img-1/thumb")
    removed = client.delete(f"/api/voices/{voice['id']}/image", headers=tokens["alice"])
    assert removed.status_code == 200 and removed.json()["image_url"] is None


def test_the_picture_shows_in_the_library_for_other_people(settings, world):
    client, tokens = client_with(settings, world, img_client([]))
    voice = add_voice(client, tokens["alice"]).json()
    upload(client, tokens["alice"], voice["id"])
    share(client, tokens["alice"], voice["id"])
    assert client.get("/api/library", headers=tokens["bob"]).json()[0]["image_url"].endswith("/img-1/thumb")


def test_only_the_owner_can_change_it(settings, world):
    client, tokens = client_with(settings, world, img_client([]))
    voice = add_voice(client, tokens["alice"]).json()
    assert upload(client, tokens["bob"], voice["id"]).status_code == 404
    assert client.delete(f"/api/voices/{voice['id']}/image", headers=tokens["bob"]).status_code == 404


def test_bad_files_are_refused_before_the_image_service_is_called(settings, world):
    log: list = []
    client, tokens = client_with(settings, world, img_client(log))
    voice = add_voice(client, tokens["alice"]).json()
    assert upload(client, tokens["alice"], voice["id"], b"x", "text/plain").status_code == 422
    assert upload(client, tokens["alice"], voice["id"], b"0" * (1024 * 1024 + 1)).status_code == 413
    assert log == []


def test_a_picture_the_service_rejects_is_a_422_and_an_outage_a_503(settings, world):
    client, tokens = client_with(settings, world, img_client([], status=415))
    voice = add_voice(client, tokens["alice"]).json()
    assert upload(client, tokens["alice"], voice["id"]).status_code == 422
    client, tokens = client_with(settings, world, img_client([], status=500))
    voice = add_voice(client, tokens["alice"]).json()
    assert upload(client, tokens["alice"], voice["id"]).status_code == 503
