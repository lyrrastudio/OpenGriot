"""OpenGriot: run every tool of the brain once on a Mac and print what breaks.

Run by the dmg workflow on a macOS runner. Safe arguments only: tools that act
(close an app, power, delete files) stop at their confirmation and are not run.
"""

from __future__ import annotations

import json
import time
import traceback

from ultron.server import ultron_brain as b

SAFE: dict[str, dict] = {
    "check_email": {"limit": 1},
    "get_weather": {"location": "Paris"},
    "app_usage": {"day": "today"},
    "web_search": {"query": "Cornimont Vosges"},
    "draft_email": {"to": "test@example.com", "subject": "Test", "body": "Bonjour"},
    "open_app": {"name": "Calculator"},
    "open_website": {"url_or_search": "https://example.com"},
    "system_status": {},
    "close_app": {"name": "Calculator"},
    "clean_temp_files": {},
    "startup_apps": {},
    "set_startup_app": {"name": "Calculator", "enabled": False},
    "browser_open": {"url": "https://example.com"},
    "browser_read": {},
    "browser_click": {"text": "More information"},
    "browser_type": {"field": "search", "text": "griot"},
    "browser_key": {"key": "Escape"},
    "browser_devtools": {},
    "remember": {"fact": "j'habite à Cornimont"},
    "recall": {},
    "forget": {"fact": "Cornimont"},
    "set_reminder": {"text": "test", "in_minutes": 60},
    "list_reminders": {},
    "cancel_reminder": {"which": "test"},
    "calendar_events": {"day": "2030-01-01"},
    "add_calendar_event": {"title": "Test Griot", "start": "2030-01-01 10:00"},
    "morning_brief": {"city": "Paris"},
    "read_screen": {"question": "Qu'y a-t-il à l'écran ?"},
    "media_control": {"action": "volume_up"},
    "set_brightness": {"level": 60},
    "find_files": {"name": "txt"},
    "open_file": {"number": 1},
    "move_file": {"number": 1, "to": "Documents"},
    "read_clipboard": {},
    "power": {"action": "sleep"},
    "sentinel_mode": {"on": False},
}
SKIP = {"lock_pc"}
RUN_HELD = {"browser_open", "add_calendar_event"}  # would lock the runner's session
SAID = {  # tools that check the user really asked
    "remember": "souviens-toi que j'habite à Cornimont",
    "forget": "oublie Cornimont",
    "read_clipboard": "qu'est-ce que j'ai copié ?",
    "read_screen": "regarde mon écran",
    "draft_email": "écris un mail à test@example.com",
}

rows = []
for t in b._tools():
    name = t["function"]["name"]
    if name in SKIP or name.startswith(("bugbounty", "mcp_")):
        continue
    args = SAFE.get(name, {})
    t0 = time.time()
    try:
        out = b._run_tool_raw("audit", name, args, SAID.get(name, name))
        held = b._DRAFTS.pop("audit", None)  # never run a held action...
        if held and name in RUN_HELD:  # ...except harmless ones, on the runner
            import importlib

            out += " => " + str(
                importlib.import_module(held["mod"]).execute(held["action"], held["args"])
            )
        bad = any(
            k in out
            for k in ("Tool failed", "Unknown tool", "Unknown action", "windll", "winreg")
        )
        rows.append((("FAIL" if bad else "ok"), name, f"{time.time() - t0:.1f}s", out[:220]))
    except Exception:
        rows.append(("CRASH", name, "", traceback.format_exc()[-300:]))

for row in rows:
    print(" | ".join(row).replace("\n", " "))
print(json.dumps({"ok": sum(r[0] == "ok" for r in rows), "total": len(rows)}))
