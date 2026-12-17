"""OpenGriot: control the Mac (volume, music, apps, lock, power, clipboard).

OpenGriot addition (not in Open Ultron). Open Ultron drives Windows through
virtual key presses, PowerShell and the Start Menu; on macOS the same tools
go through AppleScript (`osascript`) and the built-in `open`, `pmset` and
`pbpaste` commands. Replies are in French, since Griot speaks them as is.

`run()` and `execute()` return None for a tool this module doesn't handle, so
the caller falls back to its own code.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

# Apps in French -> their bundle name (bundle names stay English on a French Mac).
ALIASES = {
    "calculatrice": "Calculator",
    "calculette": "Calculator",
    "musique": "Music",
    "apple music": "Music",
    "réglages": "System Settings",
    "reglages": "System Settings",
    "réglages système": "System Settings",
    "paramètres": "System Settings",
    "préférences système": "System Settings",
    "navigateur": "Safari",
    "internet": "Safari",
    "chrome": "Google Chrome",
    "calendrier": "Calendar",
    "agenda": "Calendar",
    "plans": "Maps",
    "cartes": "Maps",
    "rappels": "Reminders",
    "contacts": "Contacts",
    "horloge": "Clock",
    "météo": "Weather",
    "meteo": "Weather",
    "aperçu": "Preview",
    "apercu": "Preview",
    "éditeur de texte": "TextEdit",
    "textedit": "TextEdit",
    "moniteur d'activité": "Activity Monitor",
    "vs code": "Visual Studio Code",
    "vscode": "Visual Studio Code",
    "code": "Visual Studio Code",
    "word": "Microsoft Word",
    "excel": "Microsoft Excel",
    "powerpoint": "Microsoft PowerPoint",
}
APP_DIRS = [
    Path("/Applications"),
    Path("/Applications/Utilities"),
    Path("/System/Applications"),
    Path("/System/Applications/Utilities"),
    Path.home() / "Applications",
]
MUSIC_APPS = ("Spotify", "Music")
POWER = {"sleep": "sleep", "restart": "restart", "shut down": "shut down"}
POWER_FR = {
    "sleep": "mettre en veille",
    "restart": "redémarrer",
    "shut down": "éteindre",
}


def osa(script: str, timeout: float = 15) -> subprocess.CompletedProcess:
    """Run an AppleScript: fixed text, app names only from find_app()."""
    return subprocess.run(
        ["osascript", "-e", script],  # nosemgrep -- fixed program, no shell
        capture_output=True,
        text=True,
        timeout=timeout,
    )


# -- Apple Mail ------------------------------------------------------------------
# OpenGriot: Griot reads and sends mail with the Mail app (the user's own
# accounts), not with an IMAP password. macOS asks once to let OpenGriot
# control Mail.

_FS, _RS = "\x1f", "\x1e"  # field / record separators, never in mail text


class MailError(RuntimeError):
    pass


def _mail(script: str, timeout: float = 60) -> str:
    try:
        r = osa(script, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise MailError(
            "Mail met trop de temps à répondre. Réessaie dans un instant."
        ) from e
    if r.returncode != 0:
        err = (r.stderr or "").strip()
        if "-1743" in err or "not allowed" in err.lower() or "autoris" in err.lower():
            raise MailError(
                "macOS n'autorise pas encore Griot à utiliser Mail : ouvre Réglages "
                "Système > Confidentialité et sécurité > Automatisation, et coche Mail "
                "sous OpenGriot."
            )
        raise MailError(f"Mail n'a pas répondu ({err[:200] or r.returncode}).")
    return r.stdout


def mail_unread(limit: int = 5) -> dict[str, Any]:
    """Unread mail in Mail's inbox, newest first (nothing is marked read)."""
    limit = max(1, min(int(limit or 5), 10))
    script = f"""
set FS to (ASCII character 31)
set RS to (ASCII character 30)
tell application "Mail"
  set msgs to (messages of inbox whose read status is false)
  set total to count of msgs
  set out to (total as text) & RS
  set n to total
  if n > {limit} then set n to {limit}
  repeat with i from 1 to n
    set m to item i of msgs
    set body to ""
    try
      set body to content of m
      if (length of body) > 400 then set body to text 1 thru 400 of body
    end try
    set out to out & (sender of m) & FS & (subject of m) & FS & ¬
      ((date received of m) as text) & FS & body & RS
  end repeat
  return out
end tell
"""
    raw = _mail(script)
    records = raw.rstrip("\n").split(_RS)
    total = int(records[0].strip() or 0)
    out = []
    for rec in records[1:]:
        f = rec.split(_FS)
        if len(f) >= 4:
            sender, subject, date, body = (x.strip() for x in f[:4])
            out.append(
                {
                    "from": sender,
                    "subject": subject or "(sans objet)",
                    "date": date,
                    "preview": " ".join(body.split())[:300],
                }
            )
    return {"unread_total": total, "messages": out}


def mail_me() -> str:
    """The address of the first account set up in Mail."""
    raw = _mail(
        'tell application "Mail" to return '
        "item 1 of (email addresses of item 1 of accounts)",
        timeout=20,
    )
    return raw.strip()


def mail_send(to: str, subject: str, body: str) -> None:
    script = f"""
tell application "Mail"
  set m to make new outgoing message with properties ¬
    {{subject:{_quote(subject)}, content:{_quote(body)}, visible:false}}
  tell m to make new to recipient at end of to recipients with properties ¬
    {{address:{_quote(to)}}}
  send m
end tell
"""
    _mail(script)


def _quote(text: str) -> str:
    """An AppleScript string literal."""
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def find_app(name: str, dirs: list[Path] | None = None) -> Path | None:
    """The installed .app the user means: exact name first, else one containing it."""
    key = name.strip().lower()
    if not key:
        return None
    key = ALIASES.get(key, key).lower()
    apps = [
        p
        for d in (dirs if dirs is not None else APP_DIRS)
        if d.is_dir()
        for p in d.glob("*.app")
    ]
    exact = next((p for p in apps if p.stem.lower() == key), None)
    return exact or next((p for p in apps if key in p.stem.lower()), None)


def volume() -> int:
    r = osa("output volume of (get volume settings)")
    try:
        return int(r.stdout.strip())
    except ValueError:
        return 50


def _media(action: str) -> str:
    verb = {
        "play_pause": "playpause",
        "next": "next track",
        "previous": "previous track",
        "stop": "pause",
    }[action]
    for app in MUSIC_APPS:
        r = osa(
            f"if application {_quote(app)} is running then "
            f"tell application {_quote(app)} to {verb}"
        )
        if (
            r.returncode == 0
            and osa(f"application {_quote(app)} is running").stdout.strip() == "true"
        ):
            return {
                "play_pause": "C'est fait.",
                "next": "Morceau suivant.",
                "previous": "Morceau précédent.",
                "stop": "Musique en pause.",
            }[action]
    return "Aucune musique n'est ouverte (Musique ou Spotify)."


def run(name: str, args: dict[str, Any], said: str) -> Any:
    """Run a tool the Mac way, or None when this module doesn't handle it."""
    if name == "media_control":
        action = str(args.get("action", "")).lower().replace(" ", "_").replace("-", "_")
        if action == "set_volume":
            level = max(0, min(int(args.get("level") or 0), 100))
            osa(f"set volume output volume {level}")
            return f"Volume réglé à {level} %."
        if action in ("volume_up", "volume_down"):
            level = max(0, min(volume() + (10 if action == "volume_up" else -10), 100))
            osa(f"set volume output volume {level}")
            return f"Volume à {level} %."
        if action == "mute":
            osa("set volume output muted not (output muted of (get volume settings))")
            muted = osa("output muted of (get volume settings)").stdout.strip()
            return "Son coupé." if muted == "true" else "Son rétabli."
        if action in ("play_pause", "next", "previous", "stop"):
            return _media(action)
        return f"Je ne connais pas l'action {action}."

    if name == "set_brightness":
        level = max(0, min(int(args.get("level") or 0), 100))
        # Brightness keys (145 down, 144 up), 16 steps from dark to full.
        script = (
            'tell application "System Events"\n'
            "repeat 16 times\nkey code 145\nend repeat\n"
            f"repeat {round(level / 6.25)} times\nkey code 144\nend repeat\n"
            "end tell"
        )
        if osa(script).returncode == 0:
            return f"Luminosité réglée à environ {level} %."
        return (
            "Je n'ai pas pu changer la luminosité. Autorise OpenGriot dans "
            "Réglages système, Confidentialité et sécurité, Accessibilité."
        )

    if name == "lock_pc":
        subprocess.run(["pmset", "displaysleepnow"], timeout=10)  # nosemgrep
        return "Mac verrouillé."

    if name == "power":
        action = str(args.get("action", "")).lower().strip()
        action = {
            "shutdown": "shut down",
            "shut_down": "shut down",
            "reboot": "restart",
        }.get(action, action)
        if action not in POWER:
            return "Je peux mettre le Mac en veille, le redémarrer ou l'éteindre."
        return {
            "confirm": f"Je vais {POWER_FR[action]} le Mac. Le travail non enregistré "
            "peut être perdu. Dis oui pour confirmer, ou annule.",
            "action": "power",
            "args": {"action": action},
        }

    if name == "read_clipboard":
        return None  # the caller checks the ask, then calls clipboard()

    if name == "open_app":
        target = str(args.get("name", "")).strip()
        app = find_app(target)
        if app is None:
            return f"Je ne trouve pas d'application qui s'appelle {target}."
        subprocess.Popen(["open", str(app)])  # nosemgrep -- an installed .app
        return f"J'ouvre {app.stem}."

    if name == "close_app":
        target = str(args.get("name", "")).strip()
        app = find_app(target)
        if app is None:
            return f"Je ne trouve pas d'application qui s'appelle {target}."
        running = osa(f"application {_quote(app.stem)} is running").stdout.strip()
        if running != "true":
            return f"{app.stem} n'est pas ouvert."
        return {
            "confirm": f"Je vais fermer {app.stem}. Le travail non enregistré peut "
            "être perdu. Dis oui pour fermer, ou annule.",
            "action": "close_app",
            "args": {"name": app.stem},
        }

    return None


def clipboard() -> str:
    r = subprocess.run(["pbpaste"], capture_output=True, text=True, timeout=10)
    return (r.stdout or "").strip()


def open_path(path: str) -> None:
    subprocess.Popen(["open", path])  # nosemgrep -- a file the user picked


def execute(action: str, args: dict[str, Any]) -> str | None:
    """Run an action the user approved, or None when this module doesn't handle it."""
    if action == "power":
        osa(f'tell application "System Events" to {POWER[args["action"]]}')
        return "Je mets le Mac en veille." if args["action"] == "sleep" else "D'accord."
    if action == "close_app":
        app = find_app(args["name"])
        if app is None:
            return f"{args['name']} n'est plus là."
        osa(f"tell application {_quote(app.stem)} to quit")
        return f"{app.stem} est fermé."
    if action == "open_file":
        open_path(args["path"])
        return f"J'ouvre {Path(args['path']).name}."
    return None
