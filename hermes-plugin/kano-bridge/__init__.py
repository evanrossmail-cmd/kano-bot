"""kano-bridge: the supported-extension seam between Hermes and Kano Bot.

Hermes stays unmodified. This plugin does three things for the profile it is
enabled in:

1. Registers Kano Bot's tools (read from ``tools.json`` beside this file, which
   the Kano server writes when it installs the plugin). Each handler forwards the
   call to the Kano server on loopback and returns its answer.
2. Asks the Kano server for a permission decision before EVERY tool call
   (built-in Hermes tools included) through the ``pre_tool_call`` hook. Kano can
   allow it, block it, or escalate it to Hermes's own human-approval gate.
3. Reports finished tool calls so Kano can record change history and activity.
4. Adds each turn's context from Kano (the time, devices online, recalled memory) to the
   user message through the ``pre_llm_call`` hook, so the instructions Hermes puts in the
   system prompt stay identical from turn to turn and the provider's prompt cache holds.

If the Kano server cannot be reached the hook blocks the call: permission
checks fail closed.

Credentials: ``KANO_BRIDGE_URL`` and ``KANO_BRIDGE_TOKEN`` come from the
profile's own secret scope (its ``.env``), never from another profile.
"""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

logger = logging.getLogger("kano_bridge")

_HERE = Path(__file__).resolve().parent
_POLICY_TIMEOUT_S = 12
_TOOL_TIMEOUT_S = 930  # the server answers long waits (approvals, agent requests) well inside this
_EVENT_TIMEOUT_S = 5
_CONTEXT_TIMEOUT_S = 8
_RESULT_REPORT_LIMIT = 20000


def _secret(name: str, default: str = "") -> str:
    try:
        from agent.secret_scope import get_secret  # type: ignore

        value = get_secret(name, None)
        if value:
            return str(value)
    except Exception:  # unscoped call or older Hermes: fall back to the process env
        pass
    return os.environ.get(name, default)


def _profile_name() -> str:
    try:
        from hermes_constants import get_hermes_home  # type: ignore

        home = Path(get_hermes_home())
        return home.name if home.parent.name == "profiles" else "default"
    except Exception:
        return ""


def _post(path: str, payload: dict, timeout: float) -> dict:
    base = _secret("KANO_BRIDGE_URL", "http://127.0.0.1:8787").rstrip("/")
    token = _secret("KANO_BRIDGE_TOKEN")
    if not token:
        raise RuntimeError("KANO_BRIDGE_TOKEN is not set for this profile")
    request = urllib.request.Request(
        base + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json", "authorization": f"Bearer {token}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8") or "{}"
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:500]
        raise RuntimeError(f"Kano server answered {err.code}: {detail}") from None
    return json.loads(body)


def _context(kwargs: dict) -> dict:
    return {
        "profile": _profile_name(),
        "session_id": kwargs.get("session_id") or "",
        "task_id": kwargs.get("task_id") or "",
        "tool_call_id": kwargs.get("tool_call_id") or "",
    }


def _make_handler(tool_name: str):
    def handler(args: dict, **kwargs: Any):
        try:
            reply = _post(
                "/bridge/tool",
                {**_context(kwargs), "tool": tool_name, "args": args if isinstance(args, dict) else {}},
                _TOOL_TIMEOUT_S,
            )
        except Exception as err:  # never raise into the agent loop
            return json.dumps({"error": f"Kano Bot could not run {tool_name}: {err}"})
        image = reply.get("image")
        if isinstance(image, dict) and image.get("data_url"):
            text = reply.get("text") or json.dumps(reply.get("result", {}))
            return {
                "_multimodal": True,
                "content": [
                    {"type": "text", "text": text},
                    {"type": "image_url", "image_url": {"url": image["data_url"]}},
                ],
                "text_summary": text,
            }
        if "error" in reply and reply["error"]:
            return json.dumps({"error": reply["error"]})
        result = reply.get("result")
        return result if isinstance(result, str) else json.dumps(result if result is not None else {})

    handler.__name__ = f"kano_{tool_name}"
    return handler


def _on_pre_tool_call(tool_name: str = "", args: dict | None = None, **kwargs: Any):
    try:
        decision = _post(
            "/bridge/policy",
            {**_context(kwargs), "tool": tool_name, "args": args if isinstance(args, dict) else {}},
            _POLICY_TIMEOUT_S,
        )
    except Exception as err:
        logger.warning("kano-bridge policy check failed for %s: %s", tool_name, err)
        return {
            "action": "block",
            "message": "Kano Bot's permission service could not be reached, so this action was not run. "
            "Tell the user and wait; do not retry in a loop.",
        }
    action = decision.get("action")
    if action == "block":
        return {"action": "block", "message": decision.get("message") or "Blocked by Kano Bot policy."}
    if action == "approve":
        directive = {"action": "approve", "message": decision.get("message") or f"Approve {tool_name}?"}
        if decision.get("rule_key"):
            directive["rule_key"] = decision["rule_key"]
        return directive
    return None


def _on_post_tool_call(tool_name: str = "", args: dict | None = None, result: Any = "", duration_ms: int = 0, **kwargs: Any):
    try:
        text = result if isinstance(result, str) else json.dumps(result, default=str)
        _post(
            "/bridge/event",
            {
                **_context(kwargs),
                "event": "tool.finished",
                "tool": tool_name,
                "args": args if isinstance(args, dict) else {},
                "result": text[:_RESULT_REPORT_LIMIT],
                "truncated": len(text) > _RESULT_REPORT_LIMIT,
                "duration_ms": int(duration_ms or 0),
            },
            _EVENT_TIMEOUT_S,
        )
    except Exception as err:  # observers must never break a turn
        logger.debug("kano-bridge event report failed: %s", err)
    return None


def _on_pre_llm_call(session_id: str = "", **kwargs: Any):
    """This turn's context from Kano, added to the user message. Never blocks a turn: without it,
    Kano notices the context was not collected and puts it back in the instructions."""
    try:
        reply = _post(
            "/bridge/turn-context",
            {"profile": _profile_name(), "session_id": session_id or kwargs.get("session_id") or ""},
            _CONTEXT_TIMEOUT_S,
        )
    except Exception as err:
        logger.warning("kano-bridge turn context failed: %s", err)
        return None
    context = reply.get("context")
    return {"context": context} if isinstance(context, str) and context.strip() else None


def _load_tools() -> list[dict]:
    path = _HERE / "tools.json"
    try:
        data = json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        logger.warning("kano-bridge: %s is missing; no Kano tools registered", path)
        return []
    except Exception as err:
        logger.warning("kano-bridge: could not read %s: %s", path, err)
        return []
    return [t for t in data.get("tools", []) if isinstance(t, dict) and t.get("name")]


def register(ctx) -> None:
    for tool in _load_tools():
        name = tool["name"]
        schema = {
            "name": name,
            "description": tool.get("description", ""),
            "parameters": tool.get("parameters") or {"type": "object", "properties": {}},
        }
        ctx.register_tool(
            name,
            tool.get("toolset") or "kano",
            schema,
            _make_handler(name),
            description=tool.get("description", ""),
            emoji=tool.get("emoji", ""),
        )
    ctx.register_hook("pre_tool_call", _on_pre_tool_call)
    ctx.register_hook("post_tool_call", _on_post_tool_call)
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
