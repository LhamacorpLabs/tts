"""Registering GPU workers in the admin API, and several workers draining the one queue."""
from __future__ import annotations

import threading
import time

import pytest

from app.workers import WorkerPool, check_worker_url

from .conftest import with_settings
from .fakes import FakeWorker
from .test_flow import make_job

LAN = "http://192.168.178.165:9000"


def add_worker(client, headers, url=LAN, name="gpu-2", token=FakeWorker.TOKEN, **extra):
    return client.post("/api/admin/workers", headers=headers, json={"name": name, "url": url, "token": token, **extra})


def job_state(client, headers, job_id):
    return client.get(f"/api/jobs/{job_id}", headers=headers).json()["state"]


# --- the registry -------------------------------------------------------------------------------------------

def test_the_worker_from_the_environment_is_registered_on_first_start(client, tokens):
    workers = client.get("/api/admin/workers", headers=tokens["root"]).json()
    assert [(w["name"], w["url"], w["enabled"]) for w in workers] == [("default", "http://gpu-1:9000", True)]
    assert "token" not in workers[0] and workers[0]["token_set"] is True


def test_a_moderator_manages_workers_but_is_not_an_admin_elsewhere(client, tokens):
    assert client.get("/api/admin/workers", headers=tokens["mod"]).status_code == 200
    assert add_worker(client, tokens["mod"]).status_code == 201
    assert client.post("/api/admin/workers/probe", headers=tokens["mod"],
                       json={"url": LAN, "token": FakeWorker.TOKEN}).status_code == 200
    assert client.get("/api/me", headers=tokens["mod"]).json()["admin"] is False
    assert client.get("/api/jobs?all=true", headers=tokens["mod"]).status_code == 403   # still not everyone's jobs


def test_only_admins_and_moderators_manage_workers(client, tokens):
    assert client.get("/api/admin/workers").status_code == 401
    for method, path in (("get", "/api/admin/workers"), ("post", "/api/admin/workers"),
                         ("patch", "/api/admin/workers/x"), ("delete", "/api/admin/workers/x"),
                         ("post", "/api/admin/workers/probe")):
        assert getattr(client, method)(path, headers=tokens["alice"]).status_code == 403, path


def test_a_lan_worker_over_plain_http_can_be_added_and_the_token_is_never_returned(client, tokens, app):
    added = add_worker(client, tokens["root"])
    assert added.status_code == 201
    body = added.json()
    assert body["url"] == LAN and body["enabled"] and "token" not in body
    assert FakeWorker.TOKEN not in added.text
    assert FakeWorker.TOKEN not in client.get("/api/admin/workers", headers=tokens["root"]).text
    assert len(app.state.pool.consumers) == 2


@pytest.mark.parametrize("url", ["http://169.254.169.254", "http://169.254.1.1:9000", "http://[fe80::1]:9000",
                                 "http://0.0.0.0:9000", "ftp://192.168.1.5", "192.168.1.5:9000", "http://",
                                 "http://192.168.1.5:9000/v1", "http://user:pw@192.168.1.5:9000",
                                 "http://192.168.1.5:99999"])
def test_unsafe_or_malformed_addresses_are_refused(client, tokens, url):
    assert add_worker(client, tokens["root"], url=url).status_code == 422


def test_loopback_and_other_private_addresses_are_allowed():
    for url in ("http://127.0.0.1:9000", "http://localhost:9000", "http://10.0.0.7:9000", "https://172.16.0.2:9000/"):
        assert check_worker_url(url) == url.rstrip("/")


def test_a_hostname_that_resolves_to_a_link_local_address_is_refused(monkeypatch):
    import socket
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("169.254.169.254", 80))])
    with pytest.raises(ValueError):
        check_worker_url("http://metadata.internal")


def test_the_same_address_cannot_be_registered_twice_and_a_token_is_required(client, tokens):
    assert add_worker(client, tokens["root"]).status_code == 201
    assert add_worker(client, tokens["root"], name="again").status_code == 409
    assert add_worker(client, tokens["root"], url="http://10.0.0.9:9000", token="  ").status_code == 422
    assert add_worker(client, tokens["root"], url="http://10.0.0.9:9000", name="").status_code == 422


# --- probing ------------------------------------------------------------------------------------------------

def test_probe_reports_reachable_wrong_token_and_unreachable(client, app, tokens):
    probe = lambda **body: client.post("/api/admin/workers/probe", headers=tokens["root"], json=body)
    ok = probe(url="http://gpu-1:9000", token=FakeWorker.TOKEN).json()
    assert ok["ok"] and ok["warnings"] == []
    assert probe(url="http://gpu-1:9000", token="wrong").json() == {"ok": False, "message": "The worker rejected the token."}
    app.state.gpu.down = True
    assert probe(url="http://gpu-1:9000", token=FakeWorker.TOKEN).json()["ok"] is False
    assert probe(url="http://169.254.169.254").status_code == 422


def test_probe_uses_the_saved_token_and_warns_when_the_worker_lacks_catalog_entries(client, app, tokens):
    worker = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    app.state.gpu.info = {**app.state.gpu.info, "presets": ["aiden"]}
    result = client.post("/api/admin/workers/probe", headers=tokens["root"],
                         json={"url": worker["url"], "id": worker["id"]}).json()
    assert result["ok"] and "presets" in result["warnings"][0] and "dylan" in result["warnings"][0]


# --- several workers, one queue -----------------------------------------------------------------------------

def test_two_workers_share_the_queue_and_no_job_runs_twice(client, app, tokens, drain):
    add_worker(client, tokens["root"], url="http://gpu-2:9000")
    jobs = [make_job(client, tokens["alice"], text=f"Job number {n}.").json()["id"] for n in range(4)]
    drain()
    assert all(job_state(client, tokens["alice"], j) == "done" for j in jobs)
    first, second = app.state.gpus["http://gpu-1:9000"], app.state.gpus["http://gpu-2:9000"]
    assert len(first.requests) >= 1 and len(second.requests) >= 1
    assert len(first.requests) + len(second.requests) == 4        # one request per job, none twice


def test_a_worker_that_is_down_leaves_the_queue_to_the_others(client, app, tokens, drain):
    add_worker(client, tokens["root"], url="http://gpu-2:9000")
    app.state.gpus["http://gpu-1:9000"].down = True
    jobs = [make_job(client, tokens["alice"], text=f"Job {n}.").json()["id"] for n in range(3)]
    drain()
    assert all(job_state(client, tokens["alice"], j) == "done" for j in jobs)
    assert app.state.gpus["http://gpu-1:9000"].requests == []
    states = {w["name"]: w["state"] for w in client.get("/api/admin/workers", headers=tokens["root"]).json()}
    assert states == {"default": "offline", "gpu-2": "online"}


def test_a_redelivered_message_does_not_make_another_worker_take_over_a_running_job(client, app, world, settings, tokens):
    add_worker(client, tokens["root"], url="http://gpu-2:9000")
    first, second = app.state.pool.consumers
    job = make_job(client, tokens["alice"]).json()
    app.state.smq.receive(settings.queue, 1, 60)             # worker 1 took the message...
    app.state.store.claim(job["id"], first.instance_id, first.process_id)     # ...and is running the job
    world.now += 61                                         # its visibility timeout ran out: SMQ redelivers
    assert second.run_once() is True                        # worker 2 gets the message, but skips the job
    assert job_state(client, tokens["alice"], job["id"]) == "running"
    assert app.state.gpus["http://gpu-2:9000"].requests == []


def test_a_disabled_worker_gets_no_jobs_and_can_be_enabled_again(client, app, tokens, drain):
    added = add_worker(client, tokens["root"], url="http://gpu-2:9000").json()
    default = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    assert client.patch(f"/api/admin/workers/{default['id']}", headers=tokens["root"], json={"enabled": False}).json()["state"] == "disabled"
    jobs = [make_job(client, tokens["alice"], text=f"Job {n}.").json()["id"] for n in range(2)]
    drain()
    assert app.state.gpus["http://gpu-1:9000"].requests == []
    assert len(app.state.gpus["http://gpu-2:9000"].requests) == 2
    assert client.patch(f"/api/admin/workers/{default['id']}", headers=tokens["root"], json={"enabled": True}).json()["state"] == "online"
    assert added["id"] != default["id"] and len(app.state.pool.consumers) == 2


def test_renaming_keeps_the_consumer_but_changing_the_token_or_address_replaces_it(client, app, tokens):
    worker = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    path, before = f"/api/admin/workers/{worker['id']}", app.state.pool.consumers[0]
    assert client.patch(path, headers=tokens["root"], json={"name": "main"}).json()["name"] == "main"
    assert app.state.pool.consumers[0] is before
    assert client.patch(path, headers=tokens["root"], json={"token": ""}).status_code == 200    # empty = keep
    assert app.state.pool.consumers[0] is before
    assert client.patch(path, headers=tokens["root"], json={"token": "new-secret"}).status_code == 200
    assert app.state.pool.consumers[0] is not before
    assert app.state.store.get_worker(worker["id"])["token"] == "new-secret"
    assert client.patch(path, headers=tokens["root"], json={"url": "http://169.254.169.254"}).status_code == 422


def test_removing_a_worker_fails_the_job_it_was_running_so_it_can_be_retried(client, app, tokens, settings):
    worker = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    consumer = app.state.pool.consumers[0]
    job = make_job(client, tokens["alice"]).json()
    app.state.store.claim(job["id"], consumer.instance_id, consumer.process_id)
    busy = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    assert busy["job"]["id"] == job["id"]

    assert client.delete(f"/api/admin/workers/{worker['id']}", headers=tokens["root"]).status_code == 204
    failed = client.get(f"/api/jobs/{job['id']}", headers=tokens["alice"]).json()
    assert failed["state"] == "failed" and "removed" in failed["error"]
    assert app.state.pool.consumers == []
    assert client.post(f"/api/jobs/{job['id']}/retry", headers=tokens["alice"]).status_code == 200


def test_jobs_wait_while_no_worker_is_registered_and_run_once_one_is_added(client, app, tokens, drain):
    only = client.get("/api/admin/workers", headers=tokens["root"]).json()[0]
    client.delete(f"/api/admin/workers/{only['id']}", headers=tokens["root"])
    job = make_job(client, tokens["alice"]).json()
    assert drain() == 0 and job_state(client, tokens["alice"], job["id"]) == "queued"
    assert client.get("/api/health").json()["gpu"] is False
    add_worker(client, tokens["root"], url="http://gpu-3:9000")
    drain()
    assert job_state(client, tokens["alice"], job["id"]) == "done"


def test_health_and_queue_count_the_workers(client, app, tokens):
    add_worker(client, tokens["root"], url="http://gpu-2:9000")
    app.state.gpus["http://gpu-2:9000"].down = True
    assert client.get("/api/health").json()["workers"] == {"online": 1, "total": 2}
    queue = client.get("/api/queue", headers=tokens["alice"]).json()
    assert queue["gpu"] is True and queue["workers"] == {"online": 1, "total": 2}


def test_the_environment_worker_is_not_registered_again_once_workers_exist(settings, world, tokens):
    app = with_settings(settings, world)
    store = app.state.store
    store.delete_worker(store.list_workers()[0]["id"])
    store.add_worker("mine", "http://10.0.0.1:9000", "t")
    app.state.pool.seed()
    assert [w["name"] for w in store.list_workers()] == ["mine"]


# --- threads ------------------------------------------------------------------------------------------------

def test_each_enabled_worker_runs_in_its_own_thread_and_a_disabled_one_stops(app, settings, tokens):
    store = app.state.store
    pool = WorkerPool(settings, store, app.state.smq, app.state.manager_factory, run_threads=True)
    store.add_worker("second", "http://gpu-2:9000", FakeWorker.TOKEN)
    try:
        pool.reconcile()
        entries = dict(pool._entries)
        assert len(entries) == 2 and all(e.alive() for e in entries.values())
        second = next(e for e in entries.values() if e.row["name"] == "second")
        store.update_worker(second.row["id"], enabled=False)
        pool.reconcile()
        second.thread.join(timeout=3)
        assert not second.thread.is_alive()
        assert len(pool.consumers) == 1
    finally:
        pool.stop()
    assert not any(e.alive() for e in entries.values())


def test_a_rename_applies_to_the_running_consumer(app, settings, tokens):
    store = app.state.store
    pool = WorkerPool(settings, store, app.state.smq, app.state.manager_factory, run_threads=False)
    pool.reconcile()
    entry = next(iter(pool._entries.values()))
    store.update_worker(entry.row["id"], name="renamed")
    pool.reconcile()
    assert entry.consumer.worker_name == "renamed" and next(iter(pool._entries.values())) is entry


def test_a_thread_per_worker_really_processes_the_queue(app, settings, tokens):
    from fastapi.testclient import TestClient
    client = TestClient(app)
    store = app.state.store
    store.add_worker("second", "http://gpu-2:9000", FakeWorker.TOKEN)
    pool = WorkerPool(settings, store, app.state.smq, app.state.manager_factory, run_threads=True)
    pool.reconcile()
    try:
        jobs = [make_job(client, tokens["alice"], text=f"Job {n}.").json()["id"] for n in range(4)]
        pool.wake()
        deadline = time.time() + 10
        while time.time() < deadline and not all(job_state(client, tokens["alice"], j) == "done" for j in jobs):
            time.sleep(0.05)
        assert all(job_state(client, tokens["alice"], j) == "done" for j in jobs)
    finally:
        pool.stop()
