"""Griot's own window on macOS: the HUD in a native WKWebView, not a browser tab.

OpenGriot addition. Run as its own process (Cocoa wants the main thread, and the
menu bar app already uses it): ``python -m ultron.griot_window URL``.
"""

from __future__ import annotations

import os
import sys
import threading
import time
import urllib.request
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


def wait_for_server(url: str, seconds: int = 300) -> bool:
    """True once the page answers. WKWebView never shows a page whose first load
    failed (pywebview only attaches the view after a load finishes): the window
    would stay black, so open it only when the server is up."""
    _log(f"waiting for {url}")
    err = ""
    for i in range(seconds):
        try:
            # never through a proxy: the page is on this Mac
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(url, timeout=2) as r:
                if r.status == 200:
                    return True
                err = f"HTTP {r.status}"
        except (OSError, ValueError) as e:
            err = str(e)
        if i in (5, 30, 120):
            _log(f"still waiting ({err})")
        time.sleep(1)
    _log(f"gave up waiting ({err})")
    return False


def watch(window, url: str) -> None:
    """Log what the page shows (for ~/Library/Logs/OpenGriot/window.log)."""
    _log(f"open {url}")
    if not window.events.loaded.wait(60):
        _log("page did not finish loading in 60 s")
        return
    for _ in range(3):
        time.sleep(4)
        try:
            state = window.evaluate_js(PROBE)
        except Exception as e:
            state = f"probe failed: {e}"
        _log(f"page {state}")
        if isinstance(state, str) and '"root":0' not in state:
            _log("page ready")
            return


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    url = args[0] if args else "http://127.0.0.1:8000/ultron"
    url += ("&" if "?" in url else "?") + "fenetre=1"  # the HUD hides its exit button
    import webview  # type: ignore[import-not-found]

    if not wait_for_server(url):
        _log(f"server never answered at {url}")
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
