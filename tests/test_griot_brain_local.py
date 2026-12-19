"""OpenGriot: on a Mac the local model is the brain (no cloud gateway)."""

import json

import httpx

from ultron.engine.ollama import OllamaEngine
from ultron.server import assistant_tools, ultron_brain


def test_ollama_host_without_scheme_becomes_a_url(monkeypatch):
    monkeypatch.setenv("OLLAMA_HOST", "127.0.0.1:11434")
    assert ultron_brain._ollama_url() == "http://127.0.0.1:11434"
    assert assistant_tools._ollama_url() == "http://127.0.0.1:11434"
    assert OllamaEngine()._host == "http://127.0.0.1:11434"
    monkeypatch.setenv("OLLAMA_HOST", "http://127.0.0.1:11434/")
    assert ultron_brain._ollama_url() == "http://127.0.0.1:11434"


class _Resp:
    def __init__(self, status, payload):
        self.status_code = status
        self._payload = payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError("x", request=None, response=None)

    def json(self):
        return self._payload


def _answer(content, tool_calls=None):
    msg = {"role": "assistant", "content": content}
    if tool_calls:
        msg["tool_calls"] = tool_calls
    return {"choices": [{"message": msg}]}


def test_local_brain_gets_tools_and_no_thinking(monkeypatch):
    sent = []

    def post(url, json=None, timeout=None):
        sent.append((url, json))
        return _Resp(200, _answer("<think>hmm</think>Il est midi."))

    monkeypatch.setattr(ultron_brain.httpx, "post", post)
    monkeypatch.setattr(ultron_brain, "_cloud_up", lambda: False)
    msg = ultron_brain._chat([{"role": "user", "content": "heure ?"}], tools=True)
    assert msg["content"] == "Il est midi."
    url, body = sent[0]
    assert url.endswith("/v1/chat/completions") and url.startswith("http")
    assert (
        body["tools"] and body["think"] is False and body["reasoning_effort"] == "none"
    )


def test_local_brain_without_tool_support_retries_plain(monkeypatch):
    calls = []

    def post(url, json=None, timeout=None):
        calls.append(json)
        return _Resp(400, {}) if "tools" in json else _Resp(200, _answer("ok"))

    monkeypatch.setattr(ultron_brain.httpx, "post", post)
    assert (
        ultron_brain._local([{"role": "user", "content": "x"}], tools=True)["content"]
        == "ok"
    )
    assert len(calls) == 2


def test_stream_uses_local_brain_when_no_gateway(monkeypatch):
    call = [
        {
            "id": "1",
            "type": "function",
            "function": {"name": "check_email", "arguments": json.dumps({})},
        }
    ]
    monkeypatch.setattr(ultron_brain, "_cloud_up", lambda: False)
    monkeypatch.setattr(
        ultron_brain.httpx, "post", lambda *a, **k: _Resp(200, _answer("", call))
    )
    gen = ultron_brain._chat_stream([{"role": "user", "content": "mes mails"}])
    out = []
    try:
        while True:
            out.append(next(gen))
    except StopIteration as stop:
        msg = stop.value
    assert out == [] and msg["tool_calls"][0]["function"]["name"] == "check_email"
