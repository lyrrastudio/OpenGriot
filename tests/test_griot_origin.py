"""OpenGriot: the HUD served by the API server itself may call it (same origin)."""

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from ultron.server import ultron_brain


def _req(origin: str | None, host: str) -> Request:
    headers = [(b"host", host.encode())]
    if origin is not None:
        headers.append((b"origin", origin.encode()))
    return Request({"type": "http", "method": "POST", "path": "/", "headers": headers})


def test_same_origin_hud_is_allowed():
    ultron_brain._check(_req("http://127.0.0.1:8000", "127.0.0.1:8000"))
    ultron_brain._check(_req("http://localhost:8001", "localhost:8001"))


def test_dev_hud_and_no_origin_still_allowed():
    ultron_brain._check(_req("http://localhost:5173", "127.0.0.1:8000"))
    ultron_brain._check(_req(None, "127.0.0.1:8000"))


@pytest.mark.parametrize(
    ("origin", "host"),
    [
        ("https://evil.example", "127.0.0.1:8000"),
        ("http://127.0.0.1:9999", "127.0.0.1:8000"),
        ("http://evil.example:8000", "evil.example:8000"),
    ],
)
def test_foreign_origin_or_host_refused(origin, host):
    with pytest.raises(HTTPException):
        ultron_brain._check(_req(origin, host))
