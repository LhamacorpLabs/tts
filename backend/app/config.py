"""Settings, read once from environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

CONSENT_TEXT = (
    "I confirm that this is my own voice, or that the speaker has given me permission to clone it, "
    "and that I will not use it to impersonate or deceive anyone."
)


# Secret files in the secrets folder that stand in for a setting when the stack already has them under these names.
SECRET_ALIASES = {"SMQ_USERNAME": ("iam_key",), "SMQ_PASSWORD": ("iam_secret",)}


def _secret(env: "os._Environ[str] | dict[str, str]", name: str) -> str:
    """A secret setting, from the first of: NAME_FILE (a path), NAME, or a file in the secrets folder
    (SECRETS_DIR, default /run/secrets, where Docker mounts secrets) called like the setting in lower case
    (smq_password) or one of its aliases (iam_secret). Empty if none exists."""
    path = env.get(f"{name}_FILE", "").strip()
    if path:
        try:
            return Path(path).read_text().strip()
        except OSError as exc:
            raise RuntimeError(f"{name}_FILE is set to {path}, which cannot be read: {exc.strerror}") from exc
    if env.get(name):
        return env[name]
    folder = Path(env.get("SECRETS_DIR", "/run/secrets"))
    for file_name in (name.lower(), *SECRET_ALIASES.get(name, ())):
        candidate = folder / file_name
        if candidate.is_file():
            return candidate.read_text().strip()
    return ""


def _bool(value: str) -> bool:
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    # "external": auth-service, SMQ and the image service below. "standalone": local accounts, a queue in the database
    # and pictures on disk; none of those services are used.
    # auth_api is the same value your other apps use (it ends in /api); smq_api is the bare base URL.
    auth_api: str
    smq_api: str
    smq_username: str
    smq_password: str
    img_api: str = "https://i.aboba.app"   # the shared image service that holds voice pictures
    queue: str = "tts/requests"
    app_mode: str = "external"
    admin_username: str = ""    # standalone: the first admin, created when there are no users yet
    admin_password: str = ""
    session_hours: int = 168     # standalone: how long a sign-in lasts
    data_dir: Path = Path("/data")
    worker_url: str = ""         # optional: registered as the first GPU worker when none exist yet
    worker_token: str = ""
    worker_timeout: float = 60.0
    catalog_path: Path = Path("catalog.yaml")
    sqlite_journal_mode: str = "DELETE"   # DELETE is safe on NFS; WAL only on a local disk
    job_max_wait_seconds: float = 3600.0   # a job still waiting for the GPU after this long is failed; 0 = never
    job_max_run_seconds: float = 120.0     # a job still running after this long is failed; 0 = never
    cors_origins: tuple[str, ...] = ()
    run_consumer: bool = True
    poll_interval: float = 2.0         # seconds between polls while there is work
    poll_max_interval: float = 30.0    # an idle consumer slows down to this
    visibility_seconds: int = 600
    max_attempts: int = 3
    sweep_after_seconds: float = 600.0  # a job still queued this long gets its message sent again; 0 disables
    max_text_chars: int = 300             # for everyone without one of the roles below
    max_text_chars_extended: int = 500    # for text_extended_roles
    text_extended_roles: tuple[str, ...] = ("TESTER", "MODERATOR", "ADMIN")
    chunk_chars: int = 300
    max_conversation_chars: int = 600     # all lines of a conversation together, the same for everyone
    max_conversation_lines: int = 40
    max_queued_per_user: int = 5
    token_cache_seconds: int = 60
    max_ref_bytes: int = 10_000_000
    storage_quota_bytes: int = 100_000_000   # per user, the same for everyone; 0 = no limit
    trash_retention_days: float = 7.0        # deleted jobs stay in the Trash this long; 0 = until emptied
    min_ref_seconds: float = 1.0
    max_ref_seconds: float = 30.0
    consent_text: str = CONSENT_TEXT
    # Music (MiniMax-Music3, its own worker). Off by default; while it is being tested only music_roles may use it.
    music_enabled: bool = False
    music_roles: tuple[str, ...] = ("TESTER", "MODERATOR", "ADMIN")
    music_queue: str = "tts/music"
    music_worker_url: str = ""       # optional: set on the first worker when it is registered from WORKER_URL
    music_max_seconds: int = 120
    music_max_lyrics_chars: int = 2000
    music_timeout: float = 3600.0    # one song, a cold model load included; uncompressed is slow

    @property
    def standalone(self) -> bool:
        return self.app_mode == "standalone"

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        mode = env.get("APP_MODE", "").strip().lower() or "external"
        if mode not in ("external", "standalone"):
            raise RuntimeError(f"APP_MODE must be 'external' or 'standalone', not '{mode}'.")
        external = mode == "external"
        names = ("WORKER_TOKEN", *(("SMQ_USERNAME", "SMQ_PASSWORD") if external else ("ADMIN_PASSWORD",)))
        secrets = {name: _secret(env, name) for name in names}
        if external:
            required = {"AUTH_API": env.get("AUTH_API"), "SMQ_API": env.get("SMQ_API"),
                        "SMQ_USERNAME": secrets["SMQ_USERNAME"], "SMQ_PASSWORD": secrets["SMQ_PASSWORD"]}
            missing = [name for name, value in required.items() if not value]
            if missing:
                raise RuntimeError("Missing environment variables (a secret can also be given as NAME_FILE): "
                                   + ", ".join(missing)
                                   + ". To run without these services, set APP_MODE=standalone.")
        return cls(
            app_mode=mode,
            auth_api=env["AUTH_API"].rstrip("/") if external else "",
            smq_api=env["SMQ_API"].rstrip("/") if external else "",
            smq_username=secrets.get("SMQ_USERNAME", ""),
            smq_password=secrets.get("SMQ_PASSWORD", ""),
            admin_username=env.get("ADMIN_USERNAME", "").strip(),
            admin_password=secrets.get("ADMIN_PASSWORD", ""),
            session_hours=int(env.get("SESSION_HOURS", "168")),
            img_api=env.get("IMG_API", "https://i.aboba.app").strip().rstrip("/") if external else "",
            queue=env.get("QUEUE_NAME", "tts/requests").strip("/"),
            data_dir=Path(env.get("DATA_DIR", "/data")),
            worker_url=env.get("WORKER_URL", "").strip().rstrip("/"),
            worker_token=secrets["WORKER_TOKEN"],
            worker_timeout=float(env.get("WORKER_TIMEOUT_SECONDS", "60")),
            sqlite_journal_mode=env.get("SQLITE_JOURNAL_MODE", "DELETE"),
            job_max_wait_seconds=float(env.get("JOB_MAX_WAIT_SECONDS", "3600")),
            job_max_run_seconds=float(env.get("JOB_MAX_RUN_SECONDS", "120")),
            catalog_path=Path(env.get("CATALOG_PATH", "catalog.yaml")),
            cors_origins=tuple(o.strip() for o in env.get("CORS_ORIGINS", "").split(",") if o.strip()),
            run_consumer=_bool(env.get("RUN_CONSUMER", "true")),
            poll_interval=float(env.get("POLL_INTERVAL_SECONDS", "2")),
            poll_max_interval=float(env.get("POLL_MAX_INTERVAL_SECONDS", "30")),
            visibility_seconds=int(env.get("VISIBILITY_SECONDS", "600")),
            max_attempts=int(env.get("MAX_ATTEMPTS", "3")),
            sweep_after_seconds=float(env.get("SWEEP_AFTER_SECONDS", "600")),
            max_text_chars=int(env.get("MAX_TEXT_CHARS", "300")),
            max_text_chars_extended=int(env.get("MAX_TEXT_CHARS_EXTENDED", "500")),
            text_extended_roles=tuple(r.strip().upper() for r in env.get("TEXT_EXTENDED_ROLES", "TESTER,MODERATOR,ADMIN").split(",") if r.strip()),
            max_conversation_chars=int(env.get("MAX_CONVERSATION_CHARS", "600")),
            max_conversation_lines=int(env.get("MAX_CONVERSATION_LINES", "40")),
            max_queued_per_user=int(env.get("MAX_QUEUED_PER_USER", "5")),
            storage_quota_bytes=int(float(env.get("STORAGE_QUOTA_MB", "100")) * 1_000_000),
            trash_retention_days=float(env.get("TRASH_RETENTION_DAYS", "7")),
            music_enabled=_bool(env.get("MUSIC_ENABLED", "false")),
            music_roles=tuple(r.strip().upper() for r in env.get("MUSIC_ROLES", "TESTER,MODERATOR,ADMIN").split(",") if r.strip()),
            music_queue=env.get("MUSIC_QUEUE_NAME", "tts/music").strip("/"),
            music_worker_url=env.get("MUSIC_WORKER_URL", "").strip().rstrip("/"),
            music_max_seconds=int(env.get("MUSIC_MAX_SECONDS", "120")),
            music_max_lyrics_chars=int(env.get("MUSIC_MAX_LYRICS_CHARS", "2000")),
            music_timeout=float(env.get("MUSIC_TIMEOUT_SECONDS", "3600")),
        )
