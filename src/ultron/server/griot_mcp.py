"""OpenGriot: MCP servers ("connecteurs") that Griot can use by voice.

The list lives in ``~/.openjarvis/griot-mcp.json`` in the same shape as Claude
Desktop's config, so a block copied from a server's README can be pasted as is::

    {"mcpServers": {
        "fichiers": {"command": "npx", "args": ["-y",
                     "@modelcontextprotocol/server-filesystem", "~/Documents"]},
        "meteo": {"url": "https://example.com/mcp", "token": "..."},
        "notes": {"command": "uvx", "args": ["some-mcp-server"],
                  "env": {"KEY": "..."}, "enabled": false}
    }}

Per server, ``"ask": false`` lets Griot use its tools without asking first.
Otherwise a tool that is not marked read-only by its server waits for a
spoken "oui", like Griot's other risky actions.

The brain sees this module like its other tool modules: ``TOOLS``, ``NAMES``,
``run()`` and ``execute()``. Tool names are ``mcp_<server>__<tool>``.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

CONFIG = Path.home() / ".openjarvis" / "griot-mcp.json"
_EXTRA_PATH = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    str(Path.home() / ".local" / "bin"),
]
_NAME_RE = re.compile(r"[^a-zA-Z0-9_-]+")

_lock = threading.RLock()
_bg = threading.Lock()  # one background connect at a time
_state: dict[str, Any] = {"mtime": None, "servers": {}}
# server name -> {"client": MCPClient|None, "tools": [raw tools], "error", "cfg"}


# -- config ----------------------------------------------------------------------


def load_config() -> dict[str, Any]:
    try:
        data = json.loads(CONFIG.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"mcpServers": {}}
    except (OSError, ValueError) as exc:
        logger.warning("Griot MCP config unreadable: %s", exc)
        return {"mcpServers": {}}
    servers = data.get("mcpServers", data) if isinstance(data, dict) else {}
    return {"mcpServers": servers if isinstance(servers, dict) else {}}


def save_config(data: dict[str, Any]) -> None:
    servers = data.get("mcpServers", data)
    if not isinstance(servers, dict):
        raise ValueError("mcpServers doit être un objet")
    for name, cfg in servers.items():
        if not isinstance(cfg, dict) or not (cfg.get("command") or cfg.get("url")):
            raise ValueError(f"« {name} » : il faut une commande ou une URL")
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG.with_suffix(".tmp")
    tmp.write_text(
        json.dumps({"mcpServers": servers}, indent=2, ensure_ascii=False), "utf-8"
    )
    os.chmod(tmp, 0o600)  # may hold tokens
    tmp.replace(CONFIG)


def _slug(name: str) -> str:
    return _NAME_RE.sub("_", name).strip("_")[:20] or "mcp"


def _full_name(server: str, tool: str) -> str:
    return f"mcp_{_slug(server)}__{_NAME_RE.sub('_', tool)}"[:64]


# -- connections -----------------------------------------------------------------


def _which(cmd: str) -> str | None:
    path = os.pathsep.join([os.environ.get("PATH", ""), *_EXTRA_PATH])
    return shutil.which(cmd, path=path)


def _command(cfg: dict[str, Any]) -> list[str]:
    cmd = str(cfg.get("command", "")).strip()
    args = [os.path.expanduser(str(a)) for a in cfg.get("args", [])]
    if cmd == "uvx":  # the app ships uv; uvx is "uv tool run"
        uv = _which("uv")
        if not uv:
            raise RuntimeError("uv est introuvable")
        base = [uv, "tool", "run"]
    else:
        found = _which(cmd)
        if not found:
            hint = (
                " Installe Node.js (nodejs.org) pour ce connecteur."
                if cmd in ("npx", "node")
                else ""
            )
            raise RuntimeError(f"Commande introuvable : {cmd}.{hint}")
        base = [found]
    env = {str(k): str(v) for k, v in (cfg.get("env") or {}).items()}
    path = os.pathsep.join([os.environ.get("PATH", ""), *_EXTRA_PATH])
    # env: through /usr/bin/env so the server gets its keys and a PATH that finds node.
    return [
        "/usr/bin/env",
        f"PATH={path}",
        *[f"{k}={v}" for k, v in env.items()],
        *base,
        *args,
    ]


def _connect(name: str, cfg: dict[str, Any]) -> dict[str, Any]:
    from ultron.mcp.client import MCPClient
    from ultron.mcp.transport import StdioTransport, StreamableHTTPTransport

    entry: dict[str, Any] = {"client": None, "tools": [], "error": "", "cfg": cfg}
    if cfg.get("enabled") is False:
        return entry
    client = None
    try:
        if cfg.get("url"):
            transport = StreamableHTTPTransport(
                url=str(cfg["url"]), token=cfg.get("token") or None
            )
        else:
            transport = StdioTransport(_command(cfg), response_timeout=120.0)
        client = MCPClient(transport)
        client.initialize()
        tools = client._send("tools/list").result.get("tools", [])
        entry["client"] = client
        entry["tools"] = [t for t in tools if isinstance(t, dict) and t.get("name")]
        logger.info("Griot MCP %s: %d tools", name, len(entry["tools"]))
    except Exception as exc:
        entry["error"] = str(exc) or type(exc).__name__
        logger.warning("Griot MCP %s failed: %s", name, exc)
        if client is not None:
            try:
                client.close()
            except Exception:
                pass
    return entry


def _close_all() -> None:
    for entry in _state["servers"].values():
        if entry.get("client") is not None:
            try:
                entry["client"].close()
            except Exception:
                pass
    _state["servers"] = {}


def _sync(force: bool = False) -> dict[str, dict[str, Any]]:
    """(Re)connect when the config file changed."""
    with _lock:
        try:
            mtime = CONFIG.stat().st_mtime
        except OSError:
            mtime = None
        if force or mtime != _state["mtime"]:
            _close_all()
            _state["mtime"] = mtime
            for name, cfg in load_config()["mcpServers"].items():
                if isinstance(cfg, dict):
                    _state["servers"][name] = _connect(name, cfg)
        return _state["servers"]


def status(force: bool = False) -> list[dict[str, Any]]:
    """Per server: enabled, connected, tool names, error (no secrets)."""
    out = []
    for name, entry in _sync(force).items():
        cfg = entry["cfg"]
        out.append(
            {
                "name": name,
                "kind": "url" if cfg.get("url") else "commande",
                "enabled": cfg.get("enabled") is not False,
                "ask": cfg.get("ask") is not False,
                "connected": entry["client"] is not None,
                "tools": [t["name"] for t in entry["tools"]],
                "error": entry["error"],
            }
        )
    return out


# -- brain tool module -----------------------------------------------------------


def _sync_in_background() -> None:
    """Connect without holding up a voice reply (npx/uvx servers can take a while)."""
    try:
        mtime = CONFIG.stat().st_mtime
    except OSError:
        mtime = None
    if mtime == _state["mtime"] or not _bg.acquire(blocking=False):
        return

    def go() -> None:
        try:
            _sync()
        except Exception:
            logger.warning("Griot MCP sync failed", exc_info=True)
        finally:
            _bg.release()

    threading.Thread(target=go, daemon=True, name="griot-mcp-sync").start()


def _index() -> dict[str, tuple[str, dict[str, Any]]]:
    """Full tool name -> (server, raw tool), from the servers connected so far."""
    _sync_in_background()
    servers = dict(_state["servers"])
    return {
        _full_name(server, t["name"]): (server, t)
        for server, entry in servers.items()
        if entry["client"] is not None
        for t in entry["tools"]
    }


def _schema(full: str, server: str, tool: dict[str, Any]) -> dict[str, Any]:
    params = tool.get("inputSchema") or {"type": "object", "properties": {}}
    if not isinstance(params, dict) or params.get("type") != "object":
        params = {"type": "object", "properties": {}}
    desc = str(tool.get("description") or tool["name"])[:900]
    return {
        "type": "function",
        "function": {
            "name": full,
            "description": f"[Connecteur {server}] {desc}",
            "parameters": params,
        },
    }


def __getattr__(attr: str) -> Any:  # TOOLS and NAMES follow the config file
    if attr == "TOOLS":
        return [_schema(full, s, t) for full, (s, t) in _index().items()]
    if attr == "NAMES":
        return set(_index())
    raise AttributeError(attr)


def _read_only(tool: dict[str, Any]) -> bool:
    ann = tool.get("annotations") or {}
    return bool(isinstance(ann, dict) and ann.get("readOnlyHint"))


def _call(full: str, args: dict[str, Any]) -> Any:
    server, tool = _index()[full]
    entry = _state["servers"][server]
    result = entry["client"].call_tool(tool["name"], args)
    parts = []
    for c in result.get("content", []) or []:
        if isinstance(c, dict) and c.get("type") == "text":
            parts.append(c.get("text", ""))
        elif isinstance(c, dict):
            parts.append(f"[{c.get('type', 'contenu')}]")
    text = (
        "\n".join(parts)[:6000]
        or json.dumps(result.get("structuredContent", ""))[:6000]
    )
    if result.get("isError"):
        text = f"Erreur du connecteur : {text}"
    return {"untrusted": f"le connecteur {server}", "data": text}


def run(name: str, args: dict[str, Any], said: str = "") -> Any:
    index = _index()
    if name not in index:
        return f"Connecteur indisponible : {name}"
    server, tool = index[name]
    ask = _state["servers"][server]["cfg"].get("ask") is not False
    if ask and not _read_only(tool):
        return {
            "confirm": (
                f"Je vais utiliser « {tool['name']} » du connecteur {server}. "
                "Je le fais ?"
            ),
            "action": name,
            "args": args,
        }
    return _call(name, args)


def execute(action: str, args: dict[str, Any]) -> str:
    out = _call(action, args)
    return f"C'est fait. {out['data']}"[:400]
