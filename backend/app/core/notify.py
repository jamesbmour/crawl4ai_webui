"""POST a JSON summary to the configured webhook when a job finishes."""
from __future__ import annotations

import logging
from typing import Any

from . import storage
from .settings import load_settings

log = logging.getLogger(__name__)


async def post_webhook(url: str, body: dict[str, Any]) -> None:
    import httpx  # installed with crawl4ai; imported lazily like the rest of the crawl stack

    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(url, json=body)
        response.raise_for_status()


def job_event(job: dict[str, Any]) -> dict[str, Any]:
    payload = job.get("payload") or {}
    return {
        "event": "job.finished",
        "job_id": job["id"],
        "type": job["type"],
        "name": job.get("label") or job.get("schedule_name"),
        "status": job["status"],
        "error": job.get("error"),
        "target": payload.get("url") or payload.get("start_url") or payload.get("urls"),
        "pages": job.get("completed_urls"),
        "total": job.get("total_urls"),
        "created_at": job.get("created_at"),
        "finished_at": job.get("finished_at"),
    }


async def job_finished(job_id: str) -> None:
    url = load_settings().get("webhook_url")
    if not url:
        return
    job = await storage.get_job(job_id)
    if job is None:
        return
    try:
        await post_webhook(url, job_event(job))
    except Exception as exc:  # noqa: BLE001 — a dead webhook must not affect crawling
        log.warning("Webhook for job %s failed: %s", job_id, exc)
