"""The shared voice library: sharing, browsing, adding, using and unsharing voices."""
from __future__ import annotations

from .conftest import with_settings
from .test_flow import add_voice, make_job


def share(client, headers, voice_id, **overrides):
    body = {"description": "Warm baritone", "language": "English", "visibility": "public", "consent": True}
    body.update(overrides)
    return client.put(f"/api/voices/{voice_id}/share", json=body, headers=headers)


def test_a_new_voice_is_private_and_not_in_the_library(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    assert voice["visibility"] == "private"
    assert client.get("/api/library", headers=tokens["bob"]).json() == []
    assert client.get(f"/api/library/{voice['id']}", headers=tokens["bob"]).status_code == 404


def test_sharing_needs_consent_and_a_valid_choice(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    assert share(client, tokens["alice"], voice["id"], consent=False).status_code == 400
    assert share(client, tokens["alice"], voice["id"], visibility="everyone").status_code == 422
    assert share(client, tokens["alice"], voice["id"], language="Klingon").status_code == 422
    assert share(client, tokens["alice"], voice["id"], description="x" * 161).status_code == 422
    assert share(client, tokens["bob"], voice["id"]).status_code == 404       # only the owner
    assert share(client, tokens["root"], voice["id"]).status_code == 404      # not even admins


def test_a_public_voice_is_listed_without_its_reference_recording(client, tokens):
    voice = add_voice(client, tokens["alice"], name="Marlowe").json()
    assert share(client, tokens["alice"], voice["id"]).json()["visibility"] == "public"
    listed = client.get("/api/library", headers=tokens["bob"]).json()
    assert [v["name"] for v in listed] == ["Marlowe"]
    assert listed[0]["owner"] == "alice" and listed[0]["added"] is False and listed[0]["mine"] is False
    assert not {"ref_text", "audio_url", "peaks"} & set(listed[0])
    assert client.get("/api/library", params={"q": "baritone"}, headers=tokens["bob"]).json()[0]["name"] == "Marlowe"
    assert client.get("/api/library", params={"q": "nothing"}, headers=tokens["bob"]).json() == []
    assert client.get(f"/api/voices/{voice['id']}/audio", headers=tokens["bob"]).status_code == 404


def test_the_display_name_is_shown_as_the_owner_when_there_is_one(world, settings):
    world.add_user("carol", display_name="Carol Q.")
    client, tokens = _client_for(world, settings, "carol", "bob")
    voice = add_voice(client, tokens["carol"]).json()
    share(client, tokens["carol"], voice["id"])
    assert client.get("/api/library", headers=tokens["bob"]).json()[0]["owner"] == "Carol Q."


def _client_for(world, settings, *names):
    from fastapi.testclient import TestClient
    from .conftest import make_app
    app = make_app(settings, world)
    return TestClient(app), {n: {"Authorization": f"Bearer {world.issue_token(n)}"} for n in names}


def test_a_link_voice_is_not_listed_but_opens_by_id(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"], visibility="link")
    assert client.get("/api/library", headers=tokens["bob"]).json() == []
    assert client.get(f"/api/library/{voice['id']}", headers=tokens["bob"]).json()["name"] == "My voice"


def test_adding_a_voice_lets_you_use_it_and_counts_the_use(client, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"])
    assert make_job(client, tokens["bob"], kind="clone", voice=voice["id"]).status_code == 404   # not added yet

    assert client.post(f"/api/library/{voice['id']}/add", headers=tokens["bob"]).status_code == 204
    assert [v["id"] for v in client.get("/api/voices", headers=tokens["bob"]).json()["library"]] == [voice["id"]]
    assert make_job(client, tokens["bob"], kind="clone", voice=voice["id"]).status_code == 201
    drain()
    assert make_job(client, tokens["alice"], kind="clone", voice=voice["id"]).status_code == 201   # the owner's own count too
    assert client.get("/api/library", headers=tokens["bob"]).json()[0]["uses"] == 2
    assert client.post(f"/api/library/{voice['id']}/add", headers=tokens["alice"]).status_code == 400


def test_removing_a_voice_from_your_list_stops_you_using_it(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"])
    client.post(f"/api/library/{voice['id']}/add", headers=tokens["bob"])
    assert client.delete(f"/api/library/{voice['id']}/add", headers=tokens["bob"]).status_code == 204
    assert client.get("/api/voices", headers=tokens["bob"]).json()["library"] == []
    assert make_job(client, tokens["bob"], kind="clone", voice=voice["id"]).status_code == 404


def test_unsharing_takes_the_voice_away_from_everyone_who_added_it(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"])
    client.post(f"/api/library/{voice['id']}/add", headers=tokens["bob"])

    assert client.delete(f"/api/voices/{voice['id']}/share", headers=tokens["alice"]).json()["visibility"] == "private"
    assert client.get("/api/library", headers=tokens["bob"]).json() == []
    assert client.get("/api/voices", headers=tokens["bob"]).json()["library"] == []
    assert make_job(client, tokens["bob"], kind="clone", voice=voice["id"]).status_code == 404
    assert make_job(client, tokens["alice"], kind="clone", voice=voice["id"]).status_code == 201


def test_deleting_a_shared_voice_removes_it_from_the_library(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"])
    client.post(f"/api/library/{voice['id']}/add", headers=tokens["bob"])
    assert client.delete(f"/api/voices/{voice['id']}", headers=tokens["alice"]).status_code == 204
    assert client.get("/api/library", headers=tokens["bob"]).json() == []
    assert client.get("/api/voices", headers=tokens["bob"]).json()["library"] == []


def test_the_owner_sees_how_often_a_voice_was_used(client, tokens, drain):
    voice = add_voice(client, tokens["alice"]).json()
    share(client, tokens["alice"], voice["id"])
    client.post(f"/api/library/{voice['id']}/add", headers=tokens["bob"])
    make_job(client, tokens["bob"], kind="clone", voice=voice["id"])
    drain()
    assert client.get("/api/voices", headers=tokens["alice"]).json()["clones"][0]["uses"] == 1


def test_a_voice_can_be_published_anonymously(client, tokens):
    voice = add_voice(client, tokens["alice"], name="Marlowe").json()
    shared = share(client, tokens["alice"], voice["id"], anonymous=True).json()
    assert shared["anonymous"] is True
    listed = client.get("/api/library", headers=tokens["bob"]).json()
    assert listed[0]["owner"] == "Anonymous" and "alice" not in str(listed)
    assert client.get("/api/library", params={"q": "alice"}, headers=tokens["bob"]).json() == []
    # the owner can switch it back without confirming consent again
    assert share(client, tokens["alice"], voice["id"], consent=False).json()["anonymous"] is False
    assert client.get("/api/library", headers=tokens["bob"]).json()[0]["owner"] == "alice"


def test_favorite_voices_are_saved_per_user(client, tokens):
    voice = add_voice(client, tokens["alice"]).json()
    url = f"/api/favorite-voices/clone/{voice['id']}"
    favorites = lambda who: client.get("/api/voices", headers=tokens[who]).json()["favorites"]
    assert client.put(url, headers=tokens["bob"]).status_code == 404        # not his to use
    assert client.put("/api/favorite-voices/preset/nobody", headers=tokens["bob"]).status_code == 404
    for _ in range(2):
        assert client.put(url, headers=tokens["alice"]).status_code == 204
    assert favorites("alice") == [f"clone:{voice['id']}"] and favorites("bob") == []
    assert client.delete(url, headers=tokens["alice"]).status_code == 204
    assert favorites("alice") == []
    client.put(url, headers=tokens["alice"])
    client.delete(f"/api/voices/{voice['id']}", headers=tokens["alice"])
    assert favorites("alice") == []
