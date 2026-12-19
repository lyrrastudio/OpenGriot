"""OpenGriot: control the Mac (volume, music, apps, lock, power, clipboard).

OpenGriot addition (not in Open Ultron). Open Ultron drives Windows through
virtual key presses, PowerShell and the Start Menu; on macOS the same tools
go through AppleScript (`osascript`) and the built-in `open`, `pmset` and
`pbpaste` commands. Replies are in French, since Griot speaks them as is.

`run()` and `execute()` return None for a tool this module doesn't handle, so
the caller falls back to its own code.
"""

from __future__ import annotations

import os
import subprocess
from datetime import datetime, timedelta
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


def _mail(script: str, timeout: float = 60, app: str = "Mail") -> str:
    try:
        r = osa(script, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise MailError(
            f"{app} met trop de temps à répondre. Réessaie dans un instant."
        ) from e
    if r.returncode != 0:
        err = (r.stderr or "").strip()
        if "-1743" in err or "not allowed" in err.lower() or "autoris" in err.lower():
            raise MailError(
                f"macOS n'autorise pas encore Griot à utiliser {app} : ouvre Réglages "
                "Système > Confidentialité et sécurité > Automatisation, "
                f"et coche {app} "
                "sous OpenGriot."
            )
        raise MailError(f"{app} n'a pas répondu ({err[:200] or r.returncode}).")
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
    raw = _mail(script, timeout=30)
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


# -- Calendar and login items (OpenGriot) ------------------------------------------
# The Calendar app holds every calendar of the Mac (iCloud, Google, Exchange...).
# macOS asks once to let OpenGriot control Calendar / System Events.


def _as_date(var: str, when: datetime) -> str:
    """AppleScript lines building a date (locale-proof: field by field)."""
    return (
        f"set {var} to current date\n"
        f"set day of {var} to 1\n"
        f"set year of {var} to {when.year}\n"
        f"set month of {var} to {when.month}\n"
        f"set day of {var} to {when.day}\n"
        f"set time of {var} to {when.hour * 3600 + when.minute * 60}\n"
    )


def calendar_events(start: datetime, end: datetime) -> list[dict[str, str]]:
    """Events between two times from the Calendar app, soonest first.
    ponytail: AppleScript does not expand repeating events past their first date."""
    script = (
        "set FS to (ASCII character 31)\nset RS to (ASCII character 30)\n"
        + _as_date("d1", start)
        + _as_date("d2", end)
        + 'set out to ""\n'
        'tell application "Calendar"\n'
        "  repeat with c in calendars\n"
        "    set evs to (every event of c whose start date < d2 and end date > d1)\n"
        "    repeat with e in evs\n"
        '      set loc to ""\n'
        "      try\n        set loc to (location of e) as text\n      end try\n"
        '      if loc is "missing value" then set loc to ""\n'
        "      set s to start date of e\n"
        '      set out to out & (summary of e) & FS & ((year of s) as text) & "-" & '
        '((month of s as integer) as text) & "-" & ((day of s) as text) & " " & '
        "((time of s) as text) & FS & ((allday event of e) as text) & FS & loc & RS\n"
        "    end repeat\n  end repeat\nend tell\nreturn out"
    )
    raw = _mail(script, timeout=45, app="Calendrier")
    out = []
    for rec in raw.rstrip("\n").split(_RS):
        f = rec.split(_FS)
        if len(f) < 4:
            continue
        title, when, allday, loc = (x.strip() for x in f[:4])
        d, secs = when.split(" ")
        y, mo, da = (int(x) for x in d.split("-"))
        at = datetime(y, mo, da) + timedelta(seconds=int(secs or 0))
        out.append(
            {
                "title": title[:120] or "(sans titre)",
                "when": f"{at:%a %d %b}" + ("" if allday == "true" else f" {at:%H:%M}"),
                "location": loc[:80],
                "_sort": at.isoformat(),
            }
        )
    out.sort(key=lambda e: e.pop("_sort"))
    return out


def add_event(title: str, start: datetime, minutes: int) -> str:
    end = start + timedelta(minutes=minutes)
    script = (
        _as_date("d1", start) + _as_date("d2", end) + 'tell application "Calendar"\n'
        "  set c to first calendar whose writable is true\n"
        f"  make new event at end of events of c with properties "
        f"{{summary:{_quote(title)}, start date:d1, end date:d2}}\n"
        "  return name of c\nend tell"
    )
    cal = _mail(script, timeout=60, app="Calendrier").strip()
    return f"C'est ajouté à ton agenda « {cal} » : {title}, le {start:%d/%m à %H:%M}."


def login_items() -> list[dict[str, Any]]:
    r = osa('tell application "System Events" to get the name of every login item')
    if r.returncode != 0:
        raise MailError(
            "macOS n'autorise pas encore Griot à lire les apps au démarrage : Réglages "
            "Système > Confidentialité et sécurité > Automatisation, "
            "coche System Events."
        )
    names = [n.strip() for n in r.stdout.split(",") if n.strip()]
    return [{"name": n, "enabled": True} for n in names]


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

    if name == "startup_apps":
        return {"startup_apps": login_items()}

    if name == "set_startup_app":
        target = str(args.get("name", "")).strip()
        enable = bool(args.get("enabled"))
        if enable:
            app = find_app(target)
            if app is None:
                return f"Je ne trouve pas d'application qui s'appelle {target}."
            return {
                "confirm": f"Je vais lancer {app.stem} au démarrage du Mac. "
                "Dis oui pour confirmer.",
                "action": "set_startup",
                "args": {"name": app.stem, "path": str(app), "enabled": True},
            }
        hit = next(
            (i["name"] for i in login_items() if target.lower() in i["name"].lower()),
            None,
        )
        if hit is None:
            return f"{target} ne se lance pas au démarrage du Mac."
        return {
            "confirm": f"Je vais empêcher {hit} de se lancer au démarrage. "
            "Dis oui pour confirmer.",
            "action": "set_startup",
            "args": {"name": hit, "enabled": False},
        }

    if name == "calendar_events" and not os.environ.get("GOOGLE_CALENDAR_ICS"):
        from ultron.server.assistant_tools import _day

        start = datetime.combine(_day(args.get("day")), datetime.min.time())
        days = max(1, min(int(args.get("days") or 1), 7))
        return {
            "untrusted": "the user's calendar (titles may come from other people)",
            "data": calendar_events(start, start + timedelta(days=days)),
        }

    if name == "add_calendar_event":
        from ultron.server.assistant_tools import _parse_when

        title = str(args.get("title", "")).strip()[:150]
        start = _parse_when(args.get("start"), None)
        if not title or start is None:
            return "Il me faut un titre et une heure de début (AAAA-MM-JJ HH:MM)."
        minutes = int(args.get("minutes") or 60)
        return {
            "confirm": f"J'ajoute « {title} » le {start:%d/%m à %H:%M} ({minutes} min) "
            "à ton agenda. Dis oui pour confirmer.",
            "action": "add_event",
            "args": {"title": title, "start": start.isoformat(), "minutes": minutes},
        }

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
    if action == "add_event":
        try:
            return add_event(
                args["title"],
                datetime.fromisoformat(args["start"]),
                int(args["minutes"]),
            )
        except MailError as exc:
            return str(exc)
    if action == "set_startup":
        if args["enabled"]:
            osa(
                'tell application "System Events" to make login item at end with '
                f"properties {{path:{_quote(args['path'])}, hidden:false}}"
            )
            return f"{args['name']} se lancera au démarrage du Mac."
        osa(
            'tell application "System Events" to delete login item '
            + _quote(args["name"])
        )
        return f"{args['name']} ne se lancera plus au démarrage."
    if action == "open_file":
        open_path(args["path"])
        return f"J'ouvre {Path(args['path']).name}."
    return None
