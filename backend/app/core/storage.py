"""SQLite persistence for jobs, per-URL results, schemas and profiles."""
from __future__ import annotations

import json
import shutil
import time
import uuid
from collections import Counter
from typing import Any, Optional
from urllib.parse import urlsplit

import aiosqlite

from .settings import ARTIFACTS_DIR, DB_PATH, ensure_dirs

_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL,
    error TEXT,
    created_at REAL NOT NULL,
    started_at REAL,
    finished_at REAL,
    total_urls INTEGER DEFAULT 0,
    completed_urls INTEGER DEFAULT 0,
    extra TEXT
);
CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    url TEXT,
    success INTEGER,
    summary TEXT NOT NULL,
    summary_slim TEXT,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_results_job_idx ON results(job_id, idx);
CREATE INDEX IF NOT EXISTS idx_results_url ON results(url);
DROP INDEX IF EXISTS idx_results_job;
CREATE TABLE IF NOT EXISTS schemas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    job_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run_at REAL NOT NULL,
    last_job_id TEXT,
    last_error TEXT,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    config TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
"""

_db: Optional[aiosqlite.Connection] = None


async def get_db() -> aiosqlite.Connection:
    global _db
    if _db is None:
        ensure_dirs()
        _db = await aiosqlite.connect(DB_PATH)
        _db.row_factory = aiosqlite.Row
        # WAL lets readers (job list/detail polling) proceed while a deep
        # crawl is writing results; busy_timeout avoids "database is locked"
        # errors under the write-per-page churn of long-running jobs.
        await _db.execute("PRAGMA journal_mode=WAL")
        await _db.execute("PRAGMA busy_timeout=5000")
        await _db.execute("PRAGMA synchronous=NORMAL")
        await _db.executescript(_SCHEMA)
        # Serialize the schema upgrade across processes using the same database.
        await _db.execute("BEGIN IMMEDIATE")
        async with _db.execute("PRAGMA table_info(results)") as cur:
            result_columns = {row["name"] for row in await cur.fetchall()}
        if "summary_slim" not in result_columns:
            await _db.execute("ALTER TABLE results ADD COLUMN summary_slim TEXT")
        async with _db.execute("PRAGMA table_info(jobs)") as cur:
            job_columns = {row["name"] for row in await cur.fetchall()}
        for column, kind in (("label", "TEXT"), ("schedule_id", "INTEGER")):
            if column not in job_columns:
                await _db.execute(f"ALTER TABLE jobs ADD COLUMN {column} {kind}")
        await _db.commit()
    return _db


async def close_db() -> None:
    global _db
    if _db is not None:
        await _db.close()
        _db = None


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------

async def create_job(job_type: str, payload: dict[str, Any], total_urls: int = 0) -> str:
    db = await get_db()
    job_id = uuid.uuid4().hex[:12]
    await db.execute(
        "INSERT INTO jobs (id, type, status, payload, created_at, total_urls) VALUES (?,?,?,?,?,?)",
        (job_id, job_type, "queued", json.dumps(payload), time.time(), total_urls),
    )
    await db.commit()
    return job_id


async def update_job(job_id: str, **fields: Any) -> None:
    if not fields:
        return
    db = await get_db()
    cols = ", ".join(f"{k} = ?" for k in fields)
    await db.execute(f"UPDATE jobs SET {cols} WHERE id = ?", (*fields.values(), job_id))
    await db.commit()


_JOB_SELECT = """SELECT j.*, s.name AS schedule_name
    FROM jobs j LEFT JOIN schedules s ON s.id = j.schedule_id"""


async def get_job(job_id: str) -> Optional[dict[str, Any]]:
    db = await get_db()
    async with db.execute(f"{_JOB_SELECT} WHERE j.id = ?", (job_id,)) as cur:
        row = await cur.fetchone()
    return _job_row(row) if row else None


async def list_jobs(limit: int = 100) -> list[dict[str, Any]]:
    db = await get_db()
    async with db.execute(
        f"{_JOB_SELECT} ORDER BY j.created_at DESC LIMIT ?", (limit,)
    ) as cur:
        rows = await cur.fetchall()
    return [_job_row(r) for r in rows]


async def finished_jobs_before(cutoff: float, keep_named: bool) -> list[str]:
    """Ids of jobs that ended before `cutoff`; named jobs are kept when asked."""
    db = await get_db()
    sql = "SELECT id FROM jobs WHERE created_at < ? AND status IN ('completed', 'failed', 'cancelled')"
    if keep_named:
        sql += " AND COALESCE(label, '') = ''"
    async with db.execute(sql, (cutoff,)) as cur:
        return [row["id"] for row in await cur.fetchall()]


async def delete_job(job_id: str) -> None:
    db = await get_db()
    await db.execute("DELETE FROM results WHERE job_id = ?", (job_id,))
    await db.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
    await db.commit()
    shutil.rmtree(ARTIFACTS_DIR / job_id, ignore_errors=True)


def _job_row(row: aiosqlite.Row) -> dict[str, Any]:
    d = dict(row)
    d["payload"] = json.loads(d["payload"]) if d.get("payload") else {}
    if d.get("extra"):
        d["extra"] = json.loads(d["extra"])
    return d


# ---------------------------------------------------------------------------
# Results
# ---------------------------------------------------------------------------

async def add_result(job_id: str, index: int, summary: dict[str, Any]) -> None:
    db = await get_db()
    await db.execute(
        """INSERT INTO results (job_id, idx, url, success, summary, summary_slim, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (
            job_id,
            index,
            summary.get("url"),
            1 if summary.get("success") else 0,
            json.dumps(summary, default=str),
            json.dumps(slim_summary(summary), default=str),
            time.time(),
        ),
    )
    await db.execute(
        "UPDATE jobs SET completed_urls = completed_urls + 1 WHERE id = ?", (job_id,)
    )
    await db.commit()


async def get_result(job_id: str, index: int) -> Optional[dict[str, Any]]:
    db = await get_db()
    async with db.execute(
        "SELECT summary FROM results WHERE job_id = ? AND idx = ? ORDER BY id LIMIT 1",
        (job_id, index),
    ) as cur:
        row = await cur.fetchone()
    return json.loads(row["summary"]) if row else None


async def get_results(job_id: str, full: bool = True) -> list[dict[str, Any]]:
    db = await get_db()
    # Older rows have no slim summary and can still be read without a rewrite.
    fields = "summary" if full else (
        "COALESCE(summary_slim, summary) AS summary, summary_slim IS NOT NULL AS is_slim"
    )
    async with db.execute(
        f"SELECT {fields} FROM results WHERE job_id = ? ORDER BY idx", (job_id,)
    ) as cur:
        rows = await cur.fetchall()
    out = []
    for row in rows:
        summary = json.loads(row["summary"])
        if not full and not row["is_slim"]:
            summary = slim_summary(summary)
        out.append(summary)
    return out


async def get_previous_result(job_id: str, index: int) -> Optional[dict[str, Any]]:
    """Latest successful result for the same URL saved by an earlier job."""
    db = await get_db()
    async with db.execute(
        """SELECT p.job_id, p.idx, p.created_at, p.summary
           FROM results c JOIN results p
             ON p.url = c.url AND p.success = 1 AND p.job_id != c.job_id AND p.created_at < c.created_at
           WHERE c.job_id = ? AND c.idx = ?
           ORDER BY p.created_at DESC LIMIT 1""",
        (job_id, index),
    ) as cur:
        row = await cur.fetchone()
    if row is None:
        return None
    return {
        "job_id": row["job_id"],
        "index": row["idx"],
        "created_at": row["created_at"],
        "summary": json.loads(row["summary"]),
    }


async def search_results(query: str, limit: int = 50) -> list[dict[str, Any]]:
    """Case-insensitive substring search over stored page markdown and URLs."""
    db = await get_db()
    # ponytail: full scan that parses every stored summary; move markdown into an
    # FTS5 table if the library grows past a few thousand pages.
    async with db.execute(
        """SELECT job_id, idx AS "index", url, created_at, pos > 0 AS in_content,
                  substr(md, max(1, pos - 80), 240) AS snippet
           FROM (
               SELECT job_id, idx, url, created_at, md, instr(lower(md), lower(:q)) AS pos
               FROM (
                   SELECT job_id, idx, url, created_at,
                          COALESCE(json_extract(summary, '$.markdown'), '') AS md
                   FROM results
               )
           )
           WHERE pos > 0 OR instr(lower(COALESCE(url, '')), lower(:q)) > 0
           ORDER BY created_at DESC LIMIT :limit""",
        {"q": query, "limit": limit},
    ) as cur:
        return [dict(row) for row in await cur.fetchall()]


async def get_page_fields(job_id: str) -> list[dict[str, Any]]:
    """The per-page fields audits, run comparisons and chunk exports read,
    without parsing whole summaries (inline HTML can be megabytes per page)."""
    db = await get_db()
    async with db.execute(
        """SELECT idx AS "index", url, success,
                  json_extract(summary, '$.status_code') AS status_code,
                  json_extract(summary, '$.error_message') AS error_message,
                  json_extract(summary, '$.metadata.title') AS title,
                  json_extract(summary, '$.metadata.description') AS description,
                  json_extract(summary, '$.markdown') AS markdown,
                  json_extract(summary, '$.fit_markdown') AS fit_markdown,
                  json_extract(summary, '$.links.internal') AS internal_links
           FROM results WHERE job_id = ? ORDER BY idx""",
        (job_id,),
    ) as cur:
        rows = [dict(row) for row in await cur.fetchall()]
    for row in rows:
        row["success"] = bool(row["success"])
        links = row["internal_links"]
        row["internal_links"] = json.loads(links) if isinstance(links, str) else []
    return rows


async def stats(days: list[str]) -> dict[str, Any]:
    """Totals for the overview page; `days` are local ISO dates, oldest first."""
    db = await get_db()
    async with db.execute("SELECT status, count(*) AS n FROM jobs GROUP BY status") as cur:
        jobs_by_status = {row["status"]: row["n"] for row in await cur.fetchall()}
    async with db.execute("SELECT count(*) AS pages, COALESCE(sum(success), 0) AS ok FROM results") as cur:
        totals = dict(await cur.fetchone())
    async with db.execute(
        """SELECT date(created_at, 'unixepoch', 'localtime') AS day, count(*) AS pages,
                  COALESCE(sum(success), 0) AS ok
           FROM results WHERE date(created_at, 'unixepoch', 'localtime') >= ? GROUP BY day""",
        (days[0],),
    ) as cur:
        by_day = {row["day"]: row for row in await cur.fetchall()}
    # ponytail: reads every stored URL; keep a host column if the library gets huge.
    async with db.execute("SELECT url FROM results WHERE url IS NOT NULL") as cur:
        hosts = Counter(urlsplit(row["url"]).hostname or "" for row in await cur.fetchall())
    hosts.pop("", None)
    return {
        "jobs": sum(jobs_by_status.values()),
        "jobs_by_status": jobs_by_status,
        "pages": totals["pages"],
        "pages_ok": totals["ok"],
        "activity": [
            {"day": day, "ok": by_day[day]["ok"] if day in by_day else 0,
             "failed": by_day[day]["pages"] - by_day[day]["ok"] if day in by_day else 0}
            for day in days
        ],
        "top_hosts": [{"host": host, "pages": n} for host, n in hosts.most_common(8)],
    }


def slim_summary(summary: dict[str, Any]) -> dict[str, Any]:
    """Lightweight view for job lists / streaming tables."""
    md = summary.get("markdown") or ""
    return {
        "index": summary.get("index"),
        "url": summary.get("url"),
        "success": summary.get("success"),
        "status_code": summary.get("status_code"),
        "error_message": summary.get("error_message"),
        "depth": summary.get("depth"),
        "score": summary.get("score"),
        "markdown_length": len(md),
        "artifacts": summary.get("artifacts", []),
    }


# ---------------------------------------------------------------------------
# Schemas library
# ---------------------------------------------------------------------------

async def create_schema(name: str, description: Optional[str], kind: str, payload: dict) -> int:
    db = await get_db()
    now = time.time()
    cur = await db.execute(
        "INSERT INTO schemas (name, description, kind, payload, created_at, updated_at) VALUES (?,?,?,?,?,?)",
        (name, description, kind, json.dumps(payload), now, now),
    )
    await db.commit()
    return cur.lastrowid


async def list_schemas() -> list[dict[str, Any]]:
    db = await get_db()
    async with db.execute("SELECT * FROM schemas ORDER BY updated_at DESC") as cur:
        rows = await cur.fetchall()
    return [_schema_row(r) for r in rows]


async def get_schema(schema_id: int) -> Optional[dict[str, Any]]:
    db = await get_db()
    async with db.execute("SELECT * FROM schemas WHERE id = ?", (schema_id,)) as cur:
        row = await cur.fetchone()
    return _schema_row(row) if row else None


async def update_schema(schema_id: int, name: str, description: Optional[str], kind: str, payload: dict) -> None:
    db = await get_db()
    await db.execute(
        "UPDATE schemas SET name=?, description=?, kind=?, payload=?, updated_at=? WHERE id=?",
        (name, description, kind, json.dumps(payload), time.time(), schema_id),
    )
    await db.commit()


async def delete_schema(schema_id: int) -> None:
    db = await get_db()
    await db.execute("DELETE FROM schemas WHERE id = ?", (schema_id,))
    await db.commit()


def _schema_row(row: aiosqlite.Row) -> dict[str, Any]:
    d = dict(row)
    d["payload"] = json.loads(d["payload"])
    return d


# ---------------------------------------------------------------------------
# Schedules
# ---------------------------------------------------------------------------

async def create_schedule(
    name: str, job_type: str, payload: dict, interval_minutes: int, next_run_at: float
) -> int:
    db = await get_db()
    cur = await db.execute(
        """INSERT INTO schedules (name, job_type, payload, interval_minutes, next_run_at, created_at)
           VALUES (?,?,?,?,?,?)""",
        (name, job_type, json.dumps(payload), interval_minutes, next_run_at, time.time()),
    )
    await db.commit()
    return cur.lastrowid


_SCHEDULE_SELECT = """SELECT s.*, j.status AS last_status, j.created_at AS last_run_at
    FROM schedules s LEFT JOIN jobs j ON j.id = s.last_job_id"""


async def list_schedules() -> list[dict[str, Any]]:
    db = await get_db()
    async with db.execute(f"{_SCHEDULE_SELECT} ORDER BY s.created_at DESC") as cur:
        return [_schedule_row(r) for r in await cur.fetchall()]


async def get_schedule(schedule_id: int) -> Optional[dict[str, Any]]:
    db = await get_db()
    async with db.execute(f"{_SCHEDULE_SELECT} WHERE s.id = ?", (schedule_id,)) as cur:
        row = await cur.fetchone()
    return _schedule_row(row) if row else None


async def due_schedules(now: float) -> list[dict[str, Any]]:
    db = await get_db()
    async with db.execute(
        f"{_SCHEDULE_SELECT} WHERE s.enabled = 1 AND s.next_run_at <= ? ORDER BY s.next_run_at", (now,)
    ) as cur:
        return [_schedule_row(r) for r in await cur.fetchall()]


async def update_schedule(schedule_id: int, **fields: Any) -> None:
    db = await get_db()
    cols = ", ".join(f"{k} = ?" for k in fields)
    await db.execute(f"UPDATE schedules SET {cols} WHERE id = ?", (*fields.values(), schedule_id))
    await db.commit()


async def delete_schedule(schedule_id: int) -> None:
    db = await get_db()
    await db.execute("UPDATE jobs SET schedule_id = NULL WHERE schedule_id = ?", (schedule_id,))
    await db.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))
    await db.commit()


def _schedule_row(row: aiosqlite.Row) -> dict[str, Any]:
    d = dict(row)
    d["payload"] = json.loads(d["payload"])
    d["enabled"] = bool(d["enabled"])
    return d


# ---------------------------------------------------------------------------
# Profiles
# ---------------------------------------------------------------------------

async def create_profile(name: str, description: Optional[str], config: dict) -> int:
    db = await get_db()
    now = time.time()
    cur = await db.execute(
        "INSERT INTO profiles (name, description, config, created_at, updated_at) VALUES (?,?,?,?,?)",
        (name, description, json.dumps(config), now, now),
    )
    await db.commit()
    return cur.lastrowid


async def list_profiles() -> list[dict[str, Any]]:
    db = await get_db()
    async with db.execute("SELECT * FROM profiles ORDER BY updated_at DESC") as cur:
        rows = await cur.fetchall()
    return [_profile_row(r) for r in rows]


async def get_profile(profile_id: int) -> Optional[dict[str, Any]]:
    db = await get_db()
    async with db.execute("SELECT * FROM profiles WHERE id = ?", (profile_id,)) as cur:
        row = await cur.fetchone()
    return _profile_row(row) if row else None


async def update_profile(profile_id: int, name: str, description: Optional[str], config: dict) -> None:
    db = await get_db()
    await db.execute(
        "UPDATE profiles SET name=?, description=?, config=?, updated_at=? WHERE id=?",
        (name, description, json.dumps(config), time.time(), profile_id),
    )
    await db.commit()


async def delete_profile(profile_id: int) -> None:
    db = await get_db()
    await db.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))
    await db.commit()


def _profile_row(row: aiosqlite.Row) -> dict[str, Any]:
    d = dict(row)
    d["config"] = json.loads(d["config"])
    return d
