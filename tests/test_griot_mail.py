"""OpenGriot: mail through Apple Mail (AppleScript mocked)."""

from __future__ import annotations

import subprocess

import pytest

from ultron.server import mac_control, ultron_brain

FS, RS = "\x1f", "\x1e"


def _done(out="", err="", code=0):
    return subprocess.CompletedProcess(["osascript"], code, out, err)


def test_unread_parses_records(monkeypatch):
    raw = (
        "7"
        + RS
        + "Awa Diop <awa@example.com>"
        + FS
        + "Réunion"
        + FS
        + "mardi"
        + FS
        + "Bonjour,\n  on se voit à 10 h ?"
        + RS
        + "news@example.com"
        + FS
        + ""
        + FS
        + "lundi"
        + FS
        + "x"
        + RS
        + "\n"
    )
    seen = {}
    monkeypatch.setattr(
        mac_control, "osa", lambda s, timeout=15: seen.setdefault("s", s) and _done(raw)
    )
    box = mac_control.mail_unread(2)
    assert box["unread_total"] == 7
    assert box["messages"][0] == {
        "from": "Awa Diop <awa@example.com>",
        "subject": "Réunion",
        "date": "mardi",
        "preview": "Bonjour, on se voit à 10 h ?",
    }
    assert box["messages"][1]["subject"] == "(sans objet)"
    assert "read status is false" in seen["s"] and "if n > 2" in seen["s"]


def test_permission_error_is_french(monkeypatch):
    monkeypatch.setattr(
        mac_control,
        "osa",
        lambda s, timeout=15: _done(
            err="Not authorized to send Apple events (-1743)", code=1
        ),
    )
    with pytest.raises(mac_control.MailError, match="Automatisation"):
        mac_control.mail_unread()


def test_send_quotes_text(monkeypatch):
    seen = {}

    def fake(s, timeout=15):
        seen["s"] = s
        return _done()

    monkeypatch.setattr(mac_control, "osa", fake)
    mac_control.mail_send("a@b.fr", 'Dis "bonjour"', "ligne\\fin")
    assert 'subject:"Dis \\"bonjour\\""' in seen["s"]
    assert 'content:"ligne\\\\fin"' in seen["s"]
    assert 'address:"a@b.fr"' in seen["s"] and "send m" in seen["s"]


def test_routing_and_spoken_summary(monkeypatch):
    monkeypatch.setattr(ultron_brain, "_MAC", True)
    monkeypatch.delenv("GMAIL_APP_PASSWORD", raising=False)
    assert ultron_brain._apple_mail()
    monkeypatch.setattr(
        mac_control,
        "mail_unread",
        lambda limit=5: {
            "unread_total": 2,
            "messages": [
                {"from": "Awa Diop <awa@example.com>", "subject": "Réunion"},
                {"from": "news@example.com", "subject": "Promo"},
            ],
        },
    )
    said = ultron_brain._instant("t", "Griot, quels sont mes mails ce matin ?")
    assert said.startswith("Tu as 2 mails non lus.")
    assert "Awa Diop : « Réunion »" in said and "news@example.com" in said


def test_gmail_keys_keep_imap(monkeypatch):
    monkeypatch.setattr(ultron_brain, "_MAC", True)
    monkeypatch.setenv("GMAIL_ADDRESS", "x@gmail.com")
    monkeypatch.setenv("GMAIL_APP_PASSWORD", "test")
    assert not ultron_brain._apple_mail()


def test_calendar_events_parse(monkeypatch):
    from datetime import datetime

    raw = (
        "Dentiste"
        + FS
        + "2030-1-2 36000"
        + FS
        + "false"
        + FS
        + "Remiremont"
        + RS
        + "Noël"
        + FS
        + "2030-1-1 0"
        + FS
        + "true"
        + FS
        + "missing value"
        + RS
    )
    seen = {}

    def fake(s, timeout=15):
        seen["s"] = s
        return _done(raw)

    monkeypatch.setattr(mac_control, "osa", fake)
    evs = mac_control.calendar_events(datetime(2030, 1, 1), datetime(2030, 1, 3))
    assert [e["title"] for e in evs] == ["Noël", "Dentiste"]
    assert evs[1]["when"].endswith("10:00") and evs[1]["location"] == "Remiremont"
    assert "set year of d1 to 2030" in seen["s"]


def test_add_event_waits_for_yes(monkeypatch):
    monkeypatch.delenv("GOOGLE_CALENDAR_ICS", raising=False)
    out = mac_control.run(
        "add_calendar_event", {"title": "Foot", "start": "2030-01-05 14:00"}, ""
    )
    assert out["action"] == "add_event" and "Dis oui" in out["confirm"]
