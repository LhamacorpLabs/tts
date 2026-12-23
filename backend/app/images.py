"""Voice pictures. In external mode they live in the shared image service (the same one Tether uses) and this app only
keeps the image id; in standalone mode they are files under DATA_DIR."""
from __future__ import annotations

import logging
import re
import uuid
from pathlib import Path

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

    def delete(self, image_id: str | None) -> None:
        """The picture stays in the user's collection on the image service, where they manage it."""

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
            raise ImageError(BAD_PICTURE, bad_picture=True)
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


BAD_PICTURE = "That picture couldn't be used. Try a JPEG, PNG, GIF or WebP under 1 MB."
_ID = re.compile(r"^[0-9a-f]{32}$")


def sniff(content: bytes) -> str | None:
    """The type the bytes themselves say they are; what the browser claimed is not trusted."""
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "image/webp"
    return None


class LocalImages:
    """Pictures as files. Each has an unguessable id and is served without a login, because <img src> sends none."""

    def __init__(self, folder: Path):
        self._folder = Path(folder)

    def thumb_url(self, image_id: str) -> str:
        return f"/api/images/{image_id}"

    def upload(self, content: bytes, filename: str, content_type: str, authorization: str) -> str:
        if not sniff(content):
            raise ImageError(BAD_PICTURE, bad_picture=True)
        image_id = uuid.uuid4().hex
        self.save(image_id, content)
        return image_id

    def save(self, image_id: str, content: bytes, allowed: tuple[str, ...] = ALLOWED_TYPES) -> bool:
        """Write a picture under a given id; False, and nothing written, when the bytes are not an allowed type."""
        if sniff(content) not in allowed or not _ID.match(image_id):
            return False
        self._folder.mkdir(parents=True, exist_ok=True)
        (self._folder / image_id).write_bytes(content)
        return True

    def read(self, image_id: str) -> tuple[bytes, str] | None:
        if not _ID.match(image_id):
            return None
        try:
            content = (self._folder / image_id).read_bytes()
        except FileNotFoundError:
            return None
        return content, sniff(content) or "application/octet-stream"

    def delete(self, image_id: str | None) -> None:
        if image_id and _ID.match(image_id):
            (self._folder / image_id).unlink(missing_ok=True)
