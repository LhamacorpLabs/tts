"""Client for SMQ. The backend signs in to the auth service with its own service account and acts as that user.

SMQ needs two headers on every call: the bearer token and X-Principal-Id, which must equal the account's username.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime
from urllib.parse import quote

import httpx


class SmqError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class SmqNotFound(SmqError):
    pass


class SmqClient:
    def __init__(self, auth_api: str, smq_api: str, username: str, password: str, *,
                 http: httpx.Client | None = None, clock=time.time):
        self._auth_api = auth_api.rstrip("/")
        self._smq_api = smq_api.rstrip("/")
        self._username = username
        self._password = password
        self._http = http or httpx.Client(timeout=15.0)
        self._clock = clock
        self._token: str | None = None
        self._expires = 0.0
        self._lock = threading.Lock()

    # --- token handling -------------------------------------------------------------------------------------

    def _login(self) -> None:
        try:
            response = self._http.post(f"{self._auth_api}/authenticate",
                                       json={"username": self._username, "password": self._password})
        except httpx.HTTPError as exc:
            raise SmqError(f"Auth service unreachable: {exc}") from exc
        if response.status_code == 202:
            raise SmqError("The SMQ service account is asked for a second step (MFA). Use a non-ADMIN account.", 202)
        if response.status_code != 200:
            raise SmqError(f"Service account login failed ({response.status_code})", response.status_code)
        data = response.json()
        token = data.get("token")
        if not token:
            raise SmqError("Service account login returned no token")
        self._token = token
        try:
            self._expires = datetime.fromisoformat(data["expirationDate"].replace("Z", "+00:00")).timestamp()
        except (KeyError, ValueError, AttributeError):
            self._expires = self._clock() + 3600

    def _bearer(self, force: bool = False) -> str:
        with self._lock:
            if force or not self._token or self._clock() > self._expires - 300:
                self._login()
            return self._token  # type: ignore[return-value]

    # --- requests -------------------------------------------------------------------------------------------

    def _request(self, method: str, path: str, json=None):
        response = None
        for attempt in (0, 1):
            headers = {"Authorization": f"Bearer {self._bearer(force=attempt == 1)}", "X-Principal-Id": self._username}
            try:
                response = self._http.request(method, self._smq_api + path, json=json, headers=headers)
            except httpx.HTTPError as exc:
                raise SmqError(f"SMQ unreachable: {exc}") from exc
            if response.status_code == 401 and attempt == 0:
                continue  # token rejected: sign in again once
            break
        assert response is not None
        if response.status_code == 404:
            raise SmqNotFound(f"{method} {path} not found", 404)
        if response.status_code >= 400:
            raise SmqError(f"{method} {path} -> {response.status_code}: {response.text[:200]}", response.status_code)
        return response.json() if response.content else None

    @staticmethod
    def _q(queue: str) -> str:
        return quote(queue, safe="/")  # queue names may contain "/"

    # --- queue API ------------------------------------------------------------------------------------------

    def ensure_queue(self, queue: str, visibility_seconds: int) -> None:
        try:
            self._request("GET", f"/api/queues/{self._q(queue)}")
            return
        except SmqNotFound:
            pass
        try:
            self._request("POST", "/api/queues", json={
                "name": queue, "description": "TTS jobs", "visibilityTimeoutSeconds": visibility_seconds})
        except SmqError as exc:
            if exc.status == 403:
                raise SmqError(f"Queue '{queue}' does not exist and the account may not create it "
                               "(smq:CreateQueue). Create it by hand.", 403) from exc
            raise

    def send(self, queue: str, body: str, delay_seconds: int | None = None) -> dict:
        payload: dict = {"body": body}
        if delay_seconds is not None:
            payload["delaySeconds"] = delay_seconds
        return self._request("POST", f"/api/queues/{self._q(queue)}/messages", json=payload)

    def receive(self, queue: str, max_messages: int = 1, visibility_seconds: int | None = None) -> list[dict]:
        payload: dict = {"maxMessages": max_messages}
        if visibility_seconds is not None:
            payload["visibilityTimeoutSeconds"] = visibility_seconds
        return self._request("POST", f"/api/queues/{self._q(queue)}/messages/receive", json=payload) or []

    def delete(self, queue: str, receipt_handle: str) -> None:
        self._request("DELETE", f"/api/queues/{self._q(queue)}/messages/{quote(receipt_handle, safe='')}")

    def change_visibility(self, queue: str, receipt_handle: str, seconds: int) -> None:
        self._request("POST", f"/api/queues/{self._q(queue)}/messages/{quote(receipt_handle, safe='')}/visibility",
                      json={"visibilityTimeoutSeconds": seconds})

    def counts(self, queue: str) -> dict:
        data = self._request("GET", f"/api/queues/{self._q(queue)}")
        return {"available": data["available"], "inFlight": data["inFlight"], "delayed": data["delayed"]}
