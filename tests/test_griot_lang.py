"""OpenGriot: the French wake word, stop words, confirmations and voice."""

from __future__ import annotations

import numpy as np
import pytest

from ultron import griot_lang as lang


@pytest.mark.parametrize(
    "heard",
    [
        "Griot",
        "Griot.",
        "Hé Griot",
        "Dis Griot, quelle heure est-il ?",
        "OK Griot",
        "Grillot",
        "Gris haut",
        "Gri-o",
        "Gréo",
        "griots",
        "Gris eau",
        "Grillo",
        "Hé Grio, ça va ?",
    ],
)
def test_wake_word_variants(heard):
    assert lang.WAKE_ANY.search(heard)
    assert lang.WAKE_PREFIX.match(heard)


@pytest.mark.parametrize(
    "heard",
    ["Grille-pain", "Le grillage", "Gringo", "Bonjour tout le monde", "Ultron"],
)
def test_not_the_wake_word(heard):
    assert not lang.WAKE_ANY.search(heard)


def test_wake_prefix_leaves_the_question():
    said = "Hé Griot, mets la musique plus fort."
    assert lang.WAKE_PREFIX.sub("", said).strip() == "mets la musique plus fort."


def test_hallucinations_and_stop_words():
    assert lang.HALLUCINATION.match("Merci.")
    assert lang.HALLUCINATION.match(
        "Sous-titres réalisés par la communauté d'Amara.org"
    )
    assert not lang.HALLUCINATION.match("merci pour ton aide")
    for word in ("stop", "Arrête.", "tais-toi", "ça suffit"):
        assert lang.STOP.match(word), word
    assert not lang.STOP.match("arrête la musique")
    # "c'est bon" confirms an email draft: it must reach the brain, not cut Griot off.
    assert not lang.STOP.match("c'est bon")


def test_learn_my_voice():
    assert lang.LEARN.search("Griot, apprends ma voix")
    assert not lang.LEARN.search("apprends-moi l'anglais")


def test_models_are_multilingual():
    assert not lang.WAKE_MODEL.endswith(".en")
    assert not lang.STT_MODEL.endswith(".en")
    assert lang.LANGUAGE == "fr"


def test_voice_is_french_and_clean_by_default():
    from ultron import ultron_voice

    assert ultron_voice.VOICE.startswith("fr-")
    tone = np.sin(np.arange(2400) / 10).astype(np.float32)
    assert np.allclose(ultron_voice.fx(tone, 24000), tone)  # no effect unless asked


def test_french_confirmations():
    pytest.importorskip("fastapi")
    from ultron.server import ultron_brain

    for yes in ("oui", "Oui, vas-y.", "d'accord", "envoie-le", "c'est bon"):
        assert ultron_brain._YES.match(yes), yes
    for no in ("non", "Annule.", "laisse tomber"):
        assert ultron_brain._NO.match(no), no
    assert not ultron_brain._YES.match("oui mais change le sujet")
    assert ultron_brain._FILLER.sub("", "Dis Griot, peux-tu baisser le volume ?") == (
        "baisser le volume"
    )


def test_desktop_uses_griot_and_mac_login_item():
    from ultron import ultron_desktop as d

    assert d._WAKE_PREFIX is lang.WAKE_PREFIX
    assert d.Brain.SYSTEM == lang.PERSONA
    plist = d._launch_agent()
    assert "com.opengriot.desktop" in plist and "ultron.ultron_desktop" in plist
    assert d.is_echo("je suis Griot ton assistant", ["Je suis Griot, ton assistant."])


def test_griot_is_said_gri_o():
    assert lang.speakable("Je suis Griot.") == "Je suis Grio."
    assert lang.speakable("Bonjour griot !") == "Bonjour grio !"
    assert lang.speakable("Griotte") == "Griotte"  # another word: untouched
