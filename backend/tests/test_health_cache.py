"""People's requests do not wait for a worker health check when a recent answer is at hand."""
import threading
import time

import httpx

from app.remote import RemoteManager

CATALOG = {"kinds": ["preset"], "presets": ["aiden"], "languages": ["English"]}


def test_a_recent_answer_is_served_while_a_new_check_runs():
    now, release, calls, down = [0.0], threading.Event(), [], [False]

    def handle(request):
        calls.append(1)
        if down[0]:
            release.wait(5)
            raise httpx.ConnectTimeout("off", request=request)
        return httpx.Response(200, json={"loaded": None})

    http = httpx.Client(base_url="http://worker.test", transport=httpx.MockTransport(handle))
    manager = RemoteManager(CATALOG, "http://worker.test", "t", http=http, health_ttl=5, clock=lambda: now[0])
    assert manager.status() is True              # nothing known yet, so this one waits

    down[0], now[0] = True, 6.0
    assert manager.status() is True              # returns at once although the server now hangs
    assert manager.status() is True              # and does not start a second check
    release.set()
    deadline = time.monotonic() + 5
    while manager._checking.locked() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert manager.status() is False and len(calls) == 2

    down[0], now[0] = False, 100.0               # too old to trust: wait for a fresh one
    assert manager.status() is True
