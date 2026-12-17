"""OpenGriot: weather in French as an instant command (Open-Meteo mocked)."""

from __future__ import annotations

from ultron.server import ultron_brain as b

W = {
    "place": "Lyon, Auvergne, France",
    "now": {"temp_c": 7.4, "sky": "overcast"},
    "today": {"min_c": 3.6, "max_c": 9.1, "rain_chance_pct": 20},
    "tomorrow": {"min_c": 1, "max_c": 8, "sky": "rain"},
}


def test_weather_today_and_tomorrow(monkeypatch):
    asked = []
    monkeypatch.setattr(b, "get_weather", lambda v: asked.append(v) or W)
    monkeypatch.setenv("GRIOT_VILLE", "Lyon")
    said = b._instant("t", "Quel temps fait-il aujourd\u2019hui ?")
    assert said.startswith("À Lyon, il fait 7 degrés avec un ciel couvert.")
    assert "20 % de risque de pluie" in said and asked == ["Lyon"]
    said = b._instant("t", "Griot, quel temps fera-t-il demain à Marseille ?")
    assert said.startswith("Demain à Lyon, de la pluie") and asked[-1] == "Marseille"
    assert b._instant("t", "la météo de demain").startswith("Demain")


def test_no_city_asks(monkeypatch):
    monkeypatch.delenv("GRIOT_VILLE", raising=False)
    monkeypatch.delenv("ULTRON_HOME_CITY", raising=False)
    monkeypatch.setattr(b, "_ville_maison", lambda: "")
    assert b._instant("t", "il pleut ?").startswith("Pour quelle ville ?")
