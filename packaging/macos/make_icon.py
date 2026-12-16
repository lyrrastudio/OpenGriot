"""Draw OpenGriot's app icon: a warm amber core inside thin gold rings.

OpenGriot addition. Writes the PNG sizes macOS wants into an .iconset folder;
build_app.sh turns it into AppIcon.icns with `iconutil`.

Usage: python make_icon.py OUT.iconset
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

INK = (14, 12, 10, 255)  # near-black, warm
GOLD = (232, 170, 70)
AMBER = (255, 178, 52)


def draw(size: int = 1024) -> Image.Image:
    s = size
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = s * 0.06
    d.rounded_rectangle((pad, pad, s - pad, s - pad), radius=s * 0.2, fill=INK)
    c = s / 2
    # glow of the core
    glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for r, a in ((s * 0.26, 70), (s * 0.2, 120), (s * 0.15, 200)):
        gd.ellipse((c - r, c - r, c + r, c + r), fill=AMBER + (a,))
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(s * 0.04)))
    d = ImageDraw.Draw(img)
    r = s * 0.12
    d.ellipse((c - r, c - r, c + r, c + r), fill=(255, 214, 120, 255))
    # rings: a full one, and a broken one like the strings of a kora
    w = max(2, round(s * 0.008))
    r1, r2 = s * 0.3, s * 0.36
    d.ellipse((c - r1, c - r1, c + r1, c + r1), outline=GOLD + (200,), width=w)
    for k in range(12):
        a0 = k * 30 + 4
        d.arc((c - r2, c - r2, c + r2, c + r2), a0, a0 + 18, fill=GOLD + (230,), width=w * 2)
    # small marks pointing at the core
    for k in range(8):
        a = math.radians(k * 45 + 22.5)
        x0, y0 = c + math.cos(a) * s * 0.4, c + math.sin(a) * s * 0.4
        x1, y1 = c + math.cos(a) * s * 0.43, c + math.sin(a) * s * 0.43
        d.line((x0, y0, x1, y1), fill=AMBER + (255,), width=w * 2)
    return img


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    big = draw(1024)
    for px in (16, 32, 128, 256, 512):
        big.resize((px, px), Image.LANCZOS).save(out / f"icon_{px}x{px}.png")
        big.resize((px * 2, px * 2), Image.LANCZOS).save(out / f"icon_{px}x{px}@2x.png")


if __name__ == "__main__":
    main()
