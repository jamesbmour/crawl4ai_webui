"""Recurring re-crawls: repeat a stored job's request every N minutes."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from fastapi import APIRouter, HTTPException

from ..core import jobs, storage
from ..models.schemas import ScheduleIn, SchedulePatch
from .crawl import can_restart, start_from_payload

router = APIRouter()
log = logging.getLogger(__name__)
TICK_SECONDS = 30


async def _launch(schedule: dict[str, Any], now: float) -> None:
    """Start one run and book the next; a run still going skips this slot."""
    fields: dict[str, Any] = {"next_run_at": now + schedule["interval_minutes"] * 60}
    if not (schedule["last_job_id"] and jobs.is_running(schedule["last_job_id"])):
        try:
            job_id = await start_from_payload(schedule["job_type"], schedule["payload"])
            await storage.update_job(job_id, schedule_id=schedule["id"])
            fields.update(last_job_id=job_id, last_error=None)
        except Exception as exc:  # noqa: BLE001 — shown on the Schedules page
            fields["last_error"] = str(getattr(exc, "detail", None) or exc)
    await storage.update_schedule(schedule["id"], **fields)


async def run_due(now: float | None = None) -> None:
    now = time.time() if now is None else now
    for schedule in await storage.due_schedules(now):
        await _launch(schedule, now)


async def run_forever() -> None:
    # ponytail: one in-process loop; with several server workers each would fire, so run one.
    while True:
        try:
            await run_due()
        except Exception:  # noqa: BLE001 — keep the loop alive
            log.exception("Schedule tick failed")
        await asyncio.sleep(TICK_SECONDS)


async def _get(schedule_id: int) -> dict[str, Any]:
    schedule = await storage.get_schedule(schedule_id)
    if schedule is None:
        raise HTTPException(404, "Schedule not found")
    return schedule


@router.get("/schedules")
async def list_schedules():
    return await storage.list_schedules()


@router.post("/schedules")
async def create_schedule(body: ScheduleIn):
    job = await storage.get_job(body.job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    if not can_restart(job["type"]):
        raise HTTPException(422, f"{job['type']} jobs cannot be scheduled")
    payload = job["payload"]
    name = job.get("label") or payload.get("url") or payload.get("start_url") or f"{len(payload.get('urls', []))} URLs"
    schedule_id = await storage.create_schedule(
        name, job["type"], payload, body.interval_minutes, time.time() + body.interval_minutes * 60
    )
    await storage.update_job(job["id"], schedule_id=schedule_id)
    return await _get(schedule_id)


@router.patch("/schedules/{schedule_id}")
async def update_schedule(schedule_id: int, body: SchedulePatch):
    schedule = await _get(schedule_id)
    fields = body.model_dump(exclude_none=True)
    if fields:
        # A new interval, or switching back on, counts from now.
        interval = fields.get("interval_minutes", schedule["interval_minutes"])
        fields["next_run_at"] = time.time() + interval * 60
        await storage.update_schedule(schedule_id, **fields)
    return await _get(schedule_id)


@router.post("/schedules/{schedule_id}/run")
async def run_schedule(schedule_id: int):
    schedule = await _get(schedule_id)
    if schedule["last_job_id"] and jobs.is_running(schedule["last_job_id"]):
        raise HTTPException(409, "The last run is still going")
    await _launch(schedule, time.time())
    return await _get(schedule_id)


@router.delete("/schedules/{schedule_id}")
async def delete_schedule(schedule_id: int):
    await storage.delete_schedule(schedule_id)
    return {"ok": True}
