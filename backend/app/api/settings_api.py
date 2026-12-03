"""App settings endpoints (LLM provider config)."""
from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException

from ..core.mapping import REGEX_BUILTIN_KEYS
from ..core import notify
from ..core.settings import load_settings, public_settings, save_settings
from ..models.schemas import SettingsIn

router = APIRouter()


@router.get("/settings")
async def get_settings():
    return public_settings()


@router.put("/settings")
async def put_settings(body: SettingsIn):
    # exclude_unset keeps saved crawl options to what the user changed, so the UI
    # can tell edits from defaults; by_alias keeps the extraction `schema` key.
    update = body.model_dump(exclude_none=True, exclude_unset=True, by_alias=True)
    # Empty string clears a value; masked token placeholder means "keep".
    token = update.get("llm_api_token")
    if token and token.startswith("********"):
        update.pop("llm_api_token")
    save_settings(update)
    return public_settings()


@router.post("/settings/webhook/test")
async def test_webhook():
    url = load_settings().get("webhook_url")
    if not url:
        raise HTTPException(409, "Save a webhook URL first")
    try:
        await notify.post_webhook(url, {"event": "test", "message": "Crawl4AI Studio webhook test", "sent_at": time.time()})
    except Exception as exc:  # noqa: BLE001 — report any delivery failure to the UI
        raise HTTPException(502, f"Webhook failed: {exc}") from exc
    return {"ok": True}


@router.get("/meta")
async def get_meta():
    """Static metadata the frontend needs (option lists etc.)."""
    try:
        from crawl4ai.__version__ import __version__ as c4ai_version
    except ImportError:
        c4ai_version = "unknown"

    return {
        "crawl4ai_version": c4ai_version,
        "regex_builtin_patterns": REGEX_BUILTIN_KEYS,
    }
