"""In-memory stand-ins for the auth service and SMQ, written from their READMEs and controllers.

They check that the backend speaks the documented protocol (bearer token plus X-Principal-Id, visibility timeouts,
receipt handles that go stale). They cannot prove it matches the real services byte for byte.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

import httpx

AUTH_HOST, SMQ_HOST = "auth.test", "smq.test"
_MESSAGES = re.compile(r"^/(.+?)/messages(?:/(receive)|/([^/]+)(/visibility)?)?$")


def _iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat().replace("+00:00", "Z")


class FakeWorld:
    def __init__(self):
        self.now = 1_000_000.0
        self.users: dict[str, dict] = {}
        self.tokens: dict[str, tuple[str, float]] = {}
        self.queues: dict[str, dict] = {}
        self.logins = 0
        self.current_calls = 0
        self.send_fails = False
        self._n = 0
        self.client = httpx.Client(transport=httpx.MockTransport(self.handle))

    # --- setup helpers --------------------------------------------------------------------------------------

    def add_user(self, username: str, password: str = "pw", roles=("USER",)) -> None:
        self.users[username] = {"id": f"id-{username}", "password": password, "roles": list(roles)}

    def issue_token(self, username: str, ttl: float = 3600) -> str:
        self._n += 1
        token = f"tok{self._n}"
        self.tokens[token] = (username, self.now + ttl)
        return token

    def messages(self, queue: str) -> list[dict]:
        return self.queues[queue]["messages"]

    # --- routing --------------------------------------------------------------------------------------------

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.host == AUTH_HOST:
            return self._auth(request, request.url.path)
        if request.url.host == SMQ_HOST:
            return self._smq(request, request.url.path)
        return httpx.Response(404)

    def _user_for(self, request: httpx.Request) -> str | None:
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            return None
        entry = self.tokens.get(header[7:])
        if not entry or entry[1] <= self.now:
            return None
        return entry[0]

    # --- auth service ---------------------------------------------------------------------------------------

    def _auth(self, request: httpx.Request, path: str) -> httpx.Response:
        if path == "/api/authenticate" and request.method == "POST":
            body = json.loads(request.content)
            user = self.users.get(body.get("username"))
            if not user or user["password"] != body.get("password"):
                return httpx.Response(401, json={"error": "bad credentials"})
            if "ADMIN" in user["roles"]:
                return httpx.Response(202, json={"mfaRequired": True, "challengeId": "c1"})
            self.logins += 1
            token = self.issue_token(body["username"])
            return httpx.Response(200, json={"token": token, "expirationDate": _iso(self.now + 3600),
                                             "roles": user["roles"]})
        if path == "/api/users/current":
            self.current_calls += 1
            username = self._user_for(request)
            if not username:
                return httpx.Response(401)
            user = self.users[username]
            return httpx.Response(200, json={"id": user["id"], "username": username, "roles": user["roles"],
                                             "emailVerified": True})
        return httpx.Response(404)

    # --- SMQ ------------------------------------------------------------------------------------------------

    def _smq(self, request: httpx.Request, path: str) -> httpx.Response:
        username = self._user_for(request)
        if not username:
            return httpx.Response(401)
        if request.headers.get("x-principal-id") != username:
            return httpx.Response(403, text="X-Principal-Id must match the caller")
        rest = path[len("/api/queues"):]
        body = json.loads(request.content) if request.content else {}

        if rest == "" and request.method == "POST":
            self.queues.setdefault(body["name"], {"visibility": body.get("visibilityTimeoutSeconds", 30),
                                                  "messages": []})
            return httpx.Response(201, json={"name": body["name"]})

        match = _MESSAGES.match(rest)
        if not match:
            queue = self.queues.get(rest.lstrip("/"))
            if queue is None:
                return httpx.Response(404)
            available = sum(1 for m in queue["messages"] if m["visible_at"] <= self.now)
            return httpx.Response(200, json={"queue": {"name": rest.lstrip("/")}, "available": available,
                                             "inFlight": len(queue["messages"]) - available, "delayed": 0})

        name, receive, handle, visibility = match.groups()
        queue = self.queues.get(name)
        if queue is None:
            return httpx.Response(404)
        if receive:
            return self._receive(queue, body)
        if handle is None and request.method == "POST":
            if self.send_fails:
                return httpx.Response(500, text="send failed")
            self._n += 1
            queue["messages"].append({"id": f"m{self._n}", "body": body["body"], "visible_at": self.now, "count": 0,
                                      "handle": None, "sent": self.now})
            return httpx.Response(201, json={"id": f"m{self._n}"})
        message = next((m for m in queue["messages"] if handle and m["handle"] == handle), None)
        if message is None:
            return httpx.Response(404)  # a stale receipt handle
        if visibility:
            message["visible_at"] = self.now + body["visibilityTimeoutSeconds"]
            return httpx.Response(204)
        if request.method == "DELETE":
            queue["messages"].remove(message)
            return httpx.Response(204)
        return httpx.Response(404)

    def _receive(self, queue: dict, body: dict) -> httpx.Response:
        timeout = body.get("visibilityTimeoutSeconds") or queue["visibility"]
        out = []
        for message in sorted(queue["messages"], key=lambda m: m["sent"]):
            if len(out) >= body.get("maxMessages", 1):
                break
            if message["visible_at"] <= self.now:
                self._n += 1
                message["count"] += 1
                message["handle"] = f"h{self._n}"
                message["visible_at"] = self.now + timeout
                out.append({"id": message["id"], "body": message["body"], "attributes": {},
                            "sentAt": _iso(message["sent"]), "receiveCount": message["count"],
                            "receiptHandle": message["handle"], "visibleAt": _iso(message["visible_at"])})
        return httpx.Response(200, json=out)
