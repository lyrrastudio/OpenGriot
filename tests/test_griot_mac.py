"""OpenGriot: French instant commands and the macOS controls (no real Mac needed)."""

from __future__ import annotations

import subprocess
from datetime import datetime

import pytest

pytest.importorskip("fastapi")

from ultron.server import assistant_tools, mac_control, ultron_brain  # noqa: E402


@pytest.fixture
def tools(monkeypatch):
    """Record the tool the instant path would run instead of running it."""
    calls: list[tuple[str, dict]] = []

    def fake(conv, name, args, said=""):
        calls.append((name, args))
        return "ok"

    monkeypatch.setattr(ultron_brain, "_run_tool", fake)
    monkeypatch.setattr(mac_control, "find_app", lambda name: name)
    monkeypatch.setattr(ultron_brain, "_MAC", True)
    return calls


def test_time_and_date_in_french():
    assert ultron_brain._heure_fr(datetime(2026, 12, 16, 8, 5)) == "Il est 8 h 05."
    assert ultron_brain._heure_fr(datetime(2026, 12, 16, 14, 0)) == "Il est 14 h."
    assert ultron_brain._heure_fr(datetime(2026, 12, 16, 0, 0)) == "Il est minuit."
    assert (
        ultron_brain._date_fr(datetime(2026, 12, 16))
        == "Nous sommes mercredi 16 décembre 2026."
    )
    assert ultron_brain._date_fr(datetime(2027, 1, 1)).startswith(
        "Nous sommes vendredi 1er janvier"
    )


@pytest.mark.parametrize(
    "said",
    ["Quelle heure est-il ?", "Griot, il est quelle heure ?", "Dis Griot, l'heure"],
)
def test_instant_time(said):
    assert ultron_brain._instant("t", said).startswith("Il est")


def test_instant_date():
    assert ultron_brain._instant("t", "On est quel jour ?").startswith("Nous sommes")


@pytest.mark.parametrize(
    ("said", "tool", "args"),
    [
        (
            "Mets le volume à 30 %",
            "media_control",
            {"action": "set_volume", "level": 30},
        ),
        ("Monte le son", "media_control", {"action": "volume_up"}),
        ("Baisse le volume s'il te plaît", "media_control", {"action": "volume_down"}),
        ("Coupe le son", "media_control", {"action": "mute"}),
        ("Mets pause", "media_control", {"action": "play_pause"}),
        ("Chanson suivante", "media_control", {"action": "next"}),
        ("Le morceau précédent", "media_control", {"action": "previous"}),
        ("Règle la luminosité à 70", "set_brightness", {"level": 70}),
        ("Verrouille le Mac", "lock_pc", {}),
        ("Ouvre la calculatrice", "open_app", {"name": "la calculatrice"}),
        ("Lance Spotify", "open_app", {"name": "Spotify"}),
    ],
)
def test_instant_commands_in_french(tools, said, tool, args):
    assert ultron_brain._instant("t", said) == "ok"
    assert tools == [(tool, args)]


def test_long_requests_go_to_the_model(tools):
    assert (
        ultron_brain._instant("t", "Ouvre Safari et cherche la météo à Dakar") is None
    )
    assert ultron_brain._instant("t", "Raconte-moi l'histoire des griots") is None
    assert tools == []


def test_french_asks_pass_the_gates():
    assert assistant_tools._asked(
        "Rappelle-moi d'appeler maman à 18 h", r"\b(remind)\b|rappelle"
    )
    out = assistant_tools.run("read_screen", {}, "mets la musique")
    assert out.startswith("Only")  # not asked about the screen: no look


def test_find_app(tmp_path):
    for name in ("Calculator", "Google Chrome", "Spotify"):
        (tmp_path / f"{name}.app").mkdir()
    find = mac_control.find_app
    assert find("calculatrice", [tmp_path]).name == "Calculator.app"
    assert find("Chrome", [tmp_path]).name == "Google Chrome.app"
    assert find("spotify", [tmp_path]).name == "Spotify.app"
    assert find("Photoshop", [tmp_path]) is None
    assert find("", [tmp_path]) is None


def test_mac_volume_and_power(monkeypatch):
    scripts: list[str] = []

    def fake_osa(script):
        scripts.append(script)
        out = "40" if script.startswith("output volume") else "false"
        return subprocess.CompletedProcess([], 0, stdout=out, stderr="")

    monkeypatch.setattr(mac_control, "osa", fake_osa)
    run = mac_control.run
    assert run("media_control", {"action": "set_volume", "level": 150}, "") == (
        "Volume réglé à 100 %."
    )
    assert scripts[-1] == "set volume output volume 100"
    assert run("media_control", {"action": "volume_up"}, "") == "Volume à 50 %."
    assert run("media_control", {"action": "play_pause"}, "").startswith("Aucune")
    held = run("power", {"action": "shutdown"}, "éteins le Mac")
    assert held["action"] == "power" and "éteindre" in held["confirm"]
    assert run("weather", {}, "") is None  # not a Mac tool: the caller handles it


def test_applescript_names_are_quoted():
    assert mac_control._quote('a"b\\c') == '"a\\"b\\\\c"'
