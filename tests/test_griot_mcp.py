"""OpenGriot: MCP connectors used by the voice brain."""

import json
import sys
import time

import pytest

from ultron.server import griot_mcp

FAKE = r"""
import json, sys
TOOLS = [
    {"name": "lire", "description": "Lit une note",
     "annotations": {"readOnlyHint": True},
     "inputSchema": {"type": "object", "properties": {"titre": {"type": "string"}}}},
    {"name": "ecrire", "description": "Ecrit une note",
     "inputSchema": {"type": "object", "properties": {"texte": {"type": "string"}}}},
]
for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    m, p = msg["method"], msg.get("params") or {}
    if m == "initialize":
        res = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
               "serverInfo": {"name": "fake", "version": "1"}}
    elif m == "tools/list":
        res = {"tools": TOOLS}
    elif m == "tools/call":
        text = p["name"] + ":" + json.dumps(p["arguments"])
        res = {"content": [{"type": "text", "text": text}]}
    else:
        res = {}
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": res}), flush=True)
"""


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    server = tmp_path / "fake_mcp.py"
    server.write_text(FAKE)
    monkeypatch.setattr(griot_mcp, "CONFIG", tmp_path / "griot-mcp.json")
    griot_mcp._close_all()
    griot_mcp._state["mtime"] = None
    yield server
    griot_mcp._close_all()


def _wait_tools():
    for _ in range(100):
        if griot_mcp.NAMES:
            return
        time.sleep(0.05)


def test_save_rejects_server_without_command_or_url(cfg):
    with pytest.raises(ValueError):
        griot_mcp.save_config({"mcpServers": {"x": {"args": []}}})


def test_claude_desktop_shape_and_status(cfg):
    griot_mcp.save_config(
        {"mcpServers": {"Mes notes": {"command": sys.executable, "args": [str(cfg)]}}}
    )
    assert json.loads(griot_mcp.CONFIG.read_text())["mcpServers"]["Mes notes"]
    (s,) = griot_mcp.status(force=True)
    assert s["connected"] and s["tools"] == ["lire", "ecrire"] and s["ask"]


def test_tools_reach_the_brain_and_risky_ones_ask_first(cfg):
    griot_mcp.save_config(
        {"mcpServers": {"notes": {"command": sys.executable, "args": [str(cfg)]}}}
    )
    _wait_tools()
    assert {"mcp_notes__lire", "mcp_notes__ecrire"} <= griot_mcp.NAMES
    names = [t["function"]["name"] for t in griot_mcp.TOOLS]
    assert "mcp_notes__lire" in names
    # read-only: runs at once, result marked untrusted
    out = griot_mcp.run("mcp_notes__lire", {"titre": "a"})
    assert out["untrusted"] and "lire" in out["data"]
    # anything else waits for a spoken yes
    out = griot_mcp.run("mcp_notes__ecrire", {"texte": "b"})
    assert "confirm" in out and out["action"] == "mcp_notes__ecrire"
    assert "ecrire" in griot_mcp.execute(out["action"], out["args"])


def test_ask_false_and_disabled(cfg):
    griot_mcp.save_config(
        {
            "mcpServers": {
                "notes": {"command": sys.executable, "args": [str(cfg)], "ask": False},
                "off": {
                    "command": sys.executable,
                    "args": [str(cfg)],
                    "enabled": False,
                },
            }
        }
    )
    _wait_tools()
    assert "data" in griot_mcp.run("mcp_notes__ecrire", {"texte": "b"})
    assert not any(n.startswith("mcp_off__") for n in griot_mcp.NAMES)


def test_missing_command_is_reported(cfg):
    griot_mcp.save_config({"mcpServers": {"x": {"command": "npx-introuvable-xyz"}}})
    (s,) = griot_mcp.status(force=True)
    assert not s["connected"] and "introuvable" in s["error"]
