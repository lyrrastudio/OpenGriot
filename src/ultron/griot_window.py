"""Griot's own window on macOS: the HUD in a native WKWebView, not a browser tab.

OpenGriot addition. Run as its own process (Cocoa wants the main thread, and the
menu bar app already uses it): ``python -m ultron.griot_window URL``.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

TITLE = "Griot"
STORAGE = Path.home() / "Library" / "Application Support" / "OpenGriot" / "window"
LOG = Path.home() / "Library" / "Logs" / "OpenGriot" / "window.log"


def _brand_app() -> None:
    """Show "Griot" and the app icon in the menu bar and the Dock, not "Python"."""
    try:
        from AppKit import NSApplication, NSImage  # type: ignore[import-not-found]
        from Foundation import NSBundle  # type: ignore[import-not-found]

        info = NSBundle.mainBundle().infoDictionary()
        if info is not None:
            info["CFBundleName"] = TITLE
        icon = os.environ.get("GRIOT_ICON", "")
        if icon and Path(icon).exists():
            image = NSImage.alloc().initWithContentsOfFile_(icon)
            if image is not None:
                NSApplication.sharedApplication().setApplicationIconImage_(image)
    except Exception:  # cosmetic only
        pass


PROBE = (
    "JSON.stringify({url: location.href,"
    " root: (document.getElementById('root') || {innerHTML: ''}).innerHTML.length,"
    " errors: window.__griotErrors || null,"
    " speech: !!(window.SpeechRecognition || window.webkitSpeechRecognition),"
    " voices: 'speechSynthesis' in window, mic: !!navigator.mediaDevices})"
)


def _log(msg: str) -> None:
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")
    except OSError:
        pass


def watch(window, url: str) -> None:
    """Reload while the server is still starting; log what the page shows."""
    _log(f"open {url}")
    for attempt in range(90):
        time.sleep(2)
        try:
            state = window.evaluate_js(PROBE)
        except Exception as e:  # window closed or not ready
            state = f"probe failed: {e}"
        if attempt in (2, 10) or attempt % 15 == 0:
            _log(f"page {state}")
        if (
            isinstance(state, str)
            and '"root":0' not in state
            and "probe failed" not in state
        ):
            _log(f"page ready {state}")
            return
        if attempt % 3 == 2:  # nothing drawn yet: the server may not be up, try again
            try:
                window.load_url(url)
            except Exception:
                return
    _log("page still empty after 3 minutes")


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    url = args[0] if args else "http://127.0.0.1:8000/ultron"
    url += ("&" if "?" in url else "?") + "fenetre=1"  # the HUD hides its exit button
    import webview  # type: ignore[import-not-found]

    _brand_app()
    STORAGE.mkdir(parents=True, exist_ok=True)
    window = webview.create_window(
        TITLE,
        url,
        width=1280,
        height=820,
        min_size=(420, 560),
        background_color="#0d0a07",
        text_select=True,
    )

    # The menu bar app writes "show" on our stdin to bring the window back.
    def listen() -> None:
        for line in sys.stdin:
            if line.strip() == "show":
                try:
                    window.restore()
                    window.show()
                    from AppKit import NSApplication  # type: ignore[import-not-found]
                    from PyObjCTools import AppHelper  # type: ignore[import-not-found]

                    app = NSApplication.sharedApplication()
                    AppHelper.callAfter(app.activateIgnoringOtherApps_, True)
                except Exception:
                    pass

    threading.Thread(target=listen, daemon=True, name="griot-window-show").start()
    threading.Thread(
        target=watch, args=(window, url), daemon=True, name="griot-window-watch"
    ).start()
    # Not private: the HUD keeps its settings (theme, voice, language) between runs.
    webview.start(private_mode=False, storage_path=str(STORAGE))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
