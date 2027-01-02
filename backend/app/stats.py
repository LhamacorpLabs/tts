"""Usage statistics for the analytics page, computed from stored jobs. Pure functions: the endpoint only fetches rows."""
from __future__ import annotations

import json
from collections import Counter
from datetime import datetime, timedelta, timezone

WAIT_EDGES = (0, 5, 10, 30, 60, 120, 300)          # seconds; the last bucket is open-ended
WAIT_LABELS = ("<5s", "5–10", "10–30", "30–60", "1–2m", "2–5m", "5m+")
TOP_VOICES, TOP_LANGUAGES, TOP_USERS, TOP_ERRORS = 8, 5, 6, 5


def window_start(now: datetime, days: int) -> datetime:
    """Midnight UTC of the first of the last `days` calendar days, today included."""
    return datetime.combine(now.date() - timedelta(days=days - 1), datetime.min.time(), tzinfo=timezone.utc)


def _t(value: str | None) -> datetime | None:
    if not value:
        return None
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _median(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[len(ordered) // 2] if ordered else 0.0


def _p95(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))] if ordered else 0.0


def _totals(jobs: list[dict]) -> dict:
    done = [j for j in jobs if j["state"] == "done"]
    return {"jobs": len(jobs), "done": len(done),
            "failed": sum(j["state"] == "failed" for j in jobs),
            "cancelled": sum(j["state"] == "cancelled" for j in jobs),
            "audio_seconds": round(sum(j["duration_seconds"] or 0 for j in done), 1),
            "chars": sum(j["chars"] or 0 for j in jobs),
            "users": len({j["owner_id"] for j in jobs})}


def build_stats(rows: list[dict], days: int, now: datetime, *, include_users: bool = False,
                clone_counts: dict[str, int] | None = None) -> dict:
    """`rows` are jobs created from `window_start(now, 2 * days)` on: the current window plus the one before it,
    which the headline numbers are compared against."""
    start = window_start(now, days)
    prev_start = window_start(now, 2 * days)
    jobs = [dict(j, at=_t(j["created_at"])) for j in rows]
    cur = [j for j in jobs if j["at"] >= start]
    prev = [j for j in jobs if prev_start <= j["at"] < start]

    daily = []
    by_day: dict[str, list[dict]] = {}
    for j in cur:
        by_day.setdefault(j["at"].date().isoformat(), []).append(j)
    for i in range(days):
        date = (start + timedelta(days=i)).date().isoformat()
        day = by_day.get(date, [])
        daily.append({"date": date, **{k: v for k, v in _totals(day).items() if k != "users"}})

    heat = [[0] * 24 for _ in range(7)]                                     # Monday first, UTC
    for j in cur:
        heat[j["at"].weekday()][j["at"].hour] += 1

    voices: Counter = Counter()
    for j in cur:
        if j["kind"] == "conversation":   # counts once for every voice that speaks in it
            voices.update({(line["label"], line["kind"]) for line in json.loads(j["script"])["lines"]})
        elif j["kind"] != "music":        # a song has no voice
            voices[(j["voice_label"] or j["voice"], j["kind"])] += 1
    languages = Counter(j["language"] for j in cur)
    kinds = Counter(j["kind"] for j in cur)

    waits = []
    for j in cur:
        began, queued = _t(j["started_at"]), _t(j["queued_at"] or j["created_at"])
        if began and queued:
            waits.append(max((began - queued).total_seconds(), 0.0))
    buckets = [0] * len(WAIT_LABELS)
    for w in waits:
        buckets[max(i for i, edge in enumerate(WAIT_EDGES) if w >= edge)] += 1

    gpus: dict[str, dict] = {}
    for j in cur:
        if not j["started_at"] or not j["worker_name"]:
            continue                                    # no worker recorded (older jobs): not listed
        g = gpus.setdefault(j["worker_name"],
                            {"name": j["worker_name"], "jobs": 0, "done": 0, "failed": 0,
                             "audio_seconds": 0.0, "render_seconds": 0.0})
        g["jobs"] += 1
        if j["state"] == "done":
            g["done"] += 1
            g["audio_seconds"] += j["duration_seconds"] or 0
            began, ended = _t(j["started_at"]), _t(j["finished_at"])
            if began and ended:
                g["render_seconds"] += max((ended - began).total_seconds(), 0.0)
        elif j["state"] == "failed":
            g["failed"] += 1
    gpu_rows = sorted(gpus.values(), key=lambda g: -g["jobs"])
    for g in gpu_rows:
        g["audio_seconds"], g["render_seconds"] = round(g["audio_seconds"], 1), round(g["render_seconds"], 1)

    errors: dict[str, dict] = {}
    for j in cur:
        if j["state"] == "failed" and j["error"]:
            e = errors.setdefault(j["error"], {"error": j["error"], "count": 0, "last": j["created_at"]})
            e["count"] += 1
            e["last"] = max(e["last"], j["created_at"])

    users = None
    if include_users:
        by_user: dict[str, dict] = {}
        for j in cur:
            u = by_user.setdefault(j["owner_id"], {"name": j["owner_name"], "jobs": 0, "chars": 0, "audio_seconds": 0.0,
                                                  "cloned_voices": (clone_counts or {}).get(j["owner_id"], 0),
                                                  "last_active": j["created_at"]})
            u["jobs"] += 1
            u["chars"] += j["chars"] or 0
            u["audio_seconds"] += (j["duration_seconds"] or 0) if j["state"] == "done" else 0
            u["last_active"] = max(u["last_active"], j["created_at"])
        users = sorted(by_user.values(), key=lambda u: -u["jobs"])[:TOP_USERS]
        for u in users:
            u["audio_seconds"] = round(u["audio_seconds"], 1)

    return {
        "days": days, "generated_at": now.isoformat(timespec="seconds"),
        "totals": _totals(cur), "previous": _totals(prev), "daily": daily,
        "kinds": {**{k: kinds.get(k, 0) for k in ("preset", "clone", "conversation")},
                  **({"music": kinds["music"]} if kinds["music"] else {})},
        "languages": [{"name": n, "count": c} for n, c in languages.most_common(TOP_LANGUAGES)],
        "voices": [{"name": n, "kind": k, "count": c} for (n, k), c in voices.most_common(TOP_VOICES)],
        "heatmap": heat,
        "gpus": gpu_rows,
        "wait": {"median": round(_median(waits), 1), "p95": round(_p95(waits), 1), "samples": len(waits),
                 "within_10s": sum(w < 10 for w in waits), "labels": list(WAIT_LABELS), "buckets": buckets},
        "errors": sorted(errors.values(), key=lambda e: -e["count"])[:TOP_ERRORS],
        "users": users,
    }
