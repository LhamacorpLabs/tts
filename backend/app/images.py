"""Voice pictures live in the shared image service (the same one Tether uses); this app only keeps the image id."""
from __future__ import annotations

import logging

import httpx

log = logging.getLogger("images")

COLLECTION_NAME = "TTS"
COLLECTION_DESCRIPTION = "Pictures of your voices in TTS Studio."
ALLOWED_TYPES = ("image/jpeg", "image/png", "image/gif", "image/webp")
MAX_BYTES = 1024 * 1024


class ImageError(Exception):
    """The image service refused the picture (`bad_picture`) or could not be reached."""

    def __init__(self, message: str, bad_picture: bool = False):
        super().__init__(message)
        self.bad_picture = bad_picture


class ImageClient:
    def __init__(self, base_url: str, http: httpx.Client | None = None):
        self._base = base_url.rstrip("/")
        self._http = http or httpx.Client(timeout=20.0)

    def thumb_url(self, image_id: str) -> str:
        return f"{self._base}/{image_id}/thumb"

    def upload(self, content: bytes, filename: str, content_type: str, authorization: str) -> str:
        """Stores a private picture in the user's "TTS" collection with their own token; returns its id."""
        headers = {"Authorization": authorization}
        try:
            collection = self._collection(headers)
            res = self._http.post(f"{self._base}/api/images", headers=headers,
                                  data={"isPrivate": "true", "collectionId": collection},
                                  files={"file": (filename, content, content_type)})
        except httpx.HTTPError as exc:
            log.warning("image upload failed: %s", exc)
            raise ImageError("The picture service is not available right now. Try again later.") from exc
        if res.status_code in (400, 413, 415):
            raise ImageError("That picture couldn't be used. Try a JPEG, PNG, GIF or WebP under 1 MB.", bad_picture=True)
        if res.status_code != 200 and res.status_code != 201:
            log.warning("image upload failed: %s %s", res.status_code, res.text[:200])
            raise ImageError("The picture service is not available right now. Try again later.")
        return str(res.json()["id"])

    def _collection(self, headers: dict[str, str]) -> str:
        res = self._http.get(f"{self._base}/api/collections", headers=headers)
        res.raise_for_status()
        for found in res.json():
            if str(found.get("name", "")).lower() == COLLECTION_NAME.lower():
                return str(found["id"])
        created = self._http.post(f"{self._base}/api/collections", headers=headers,
                                  json={"name": COLLECTION_NAME, "description": COLLECTION_DESCRIPTION, "isPublic": False})
        created.raise_for_status()
        return str(created.json()["id"])
