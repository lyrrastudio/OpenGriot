"""Griot's language: the French wake word, speech-to-text settings and voice.

OpenGriot addition (not in Open Ultron). Everything the desktop app needs to
hear "Griot" and answer in French lives here, as plain data and regexes, so it
can be tested without a microphone.

Speech-to-text mishears a short, uncommon word like "Griot" in many ways. The
list below is what Whisper wrote for it in French; add a spelling to _GRIOT
if Griot misses you (each wake check is logged as "Wake check: ..." in
~/.openjarvis/desktop.log).
"""

from __future__ import annotations

import os
import re

NAME = "Griot"
LANGUAGE = os.environ.get("GRIOT_LANGUAGE", "fr")

# Multilingual Whisper models: the ".en" ones Open Ultron used only know English.
# tiny checks the first second of every burst of speech for "Griot" (fast, CPU);
# small writes down the question itself (accurate in French, fine on Apple silicon).
WAKE_MODEL = os.environ.get("GRIOT_WAKE_MODEL", "tiny")
STT_MODEL = os.environ.get("GRIOT_STT_MODEL", "small")

# "Griot" is said "gri-o" in French: the t is silent. These are the spellings
# speech-to-text gives for that sound (and for "gri-ott", in case).
_GRIOT = (
    r"(griots?|grillots?|gri[ -]?ot|gri[ -]?o|gris[ -]?(haut|o|eau|ot|os)|"
    r"gr[ié]au[xs]?|gr[ié]o|gr[ié]ot|grio|griaut|gryot|gree[ -]?oh|gree[ -]?o|griyo|"
    r"grillo|grilo|grieux|gri-eau|grizo)"
)
# Wake phrase: "Griot", "Hé Griot", "Dis Griot", "OK Griot"... at the start.
WAKE_PREFIX = re.compile(
    r"^\W*(h[eé]|hey|eh|dis|dites|ok|okay|salut|bonjour|allo|allô)?\W*"
    + _GRIOT
    + r"\b\W*",
    re.I,
)
# Detection: "Griot" anywhere in the short burst checked for the wake word.
WAKE_ANY = re.compile(r"\b" + _GRIOT + r"\b", re.I)

# Words that help Whisper spell names right (its "initial prompt").
STT_HINTS = (
    "Griot, rappel, réveil, météo, agenda, Gmail, Telegram, YouTube, Safari, "
    "Chrome, Spotify, Musique."
)

# Things Whisper "hears" in silence or noise (subtitles it was trained on).
HALLUCINATION = re.compile(
    r"^\W*(merci( beaucoup)?|merci d'avoir regardé|sous-titr(es|age).*|"
    r"thank you|thanks for watching|you|bye|au revoir|\.+|ok(ay)?|d'accord|"
    r"amara\.org.*)\W*$",
    re.I,
)
# Cut Griot off.
STOP = re.compile(
    r"^\W*(stop|arr[eê]te|arr[eê]te-toi|tais-toi|chut|silence|attends|"
    r"annule|[çc]a suffit|wait|enough|cancel)\b\W*$",
    re.I,
)
# "Learn my voice" opens the voice setup in the window.
LEARN = re.compile(
    r"\b(apprends|enregistre|m[ée]morise|retiens|configure) ma voix\b|"
    r"\b(learn|record|remember) my voice\b",
    re.I,
)

# What Griot says.
READY = "Oui ?"
ONLINE = "Griot est prêt."
NO_BRAIN = "Désolé, je n'arrive pas à joindre mon cerveau pour le moment."

PERSONA = (
    "Tu es Griot, l'assistant personnel de l'utilisateur, créé par ton créateur. "
    "Comme les griots d'Afrique de l'Ouest, tu es chaleureux, sage, précis, et tu "
    "racontes clairement. Tu tutoies l'utilisateur. Tu parles à voix haute : "
    "réponds toujours en français, en une à trois phrases courtes, sans liste "
    "ni markdown."
)
INTRO_Q = "Qui es-tu, et est-ce que NVIDIA t'a fabriqué ?"
INTRO_A = "Je suis Griot, une intelligence artificielle créée par ton créateur."

# Said out loud, "Griot" must sound "gri-o" (silent t). Some voices read the
# t, so the voices are given the spelling "Grio".
_SAY_NAME = re.compile(r"\bgriot\b", re.I)


def speakable(text: str) -> str:
    """Text for the voice: "Griot" spelled the way it is said ("gri-o")."""
    return _SAY_NAME.sub(lambda m: "Grio" if m.group(0)[0].isupper() else "grio", text)


# Voices. Edge neural voices need internet; the macOS voice works offline.
EDGE_VOICE = os.environ.get("GRIOT_VOICE", "fr-FR-HenriNeural")
MAC_VOICE = os.environ.get("GRIOT_MAC_VOICE", "Thomas")
_BEST: list[str] = []


def best_mac_voice() -> str:
    """The most natural French voice installed on this Mac: a Premium or Enhanced
    voice if the user downloaded one, else Thomas (GRIOT_MAC_VOICE overrides)."""
    if os.environ.get("GRIOT_MAC_VOICE"):
        return MAC_VOICE
    if not _BEST:
        import subprocess

        try:
            listing = subprocess.run(
                ["/usr/bin/say", "-v", "?"], capture_output=True, text=True, timeout=10
            ).stdout
        except (OSError, subprocess.SubprocessError):
            listing = ""
        french = [
            line.split("  ")[0].strip()
            for line in listing.splitlines()
            if " fr_" in line
        ]
        rank = ("(Premium)", "(Enhanced)", "(Améliorée)", "Thomas")
        best = next(
            (v for tag in rank for v in french if tag in v), french[0] if french else ""
        )
        _BEST.append(best or MAC_VOICE)
    return _BEST[0]
