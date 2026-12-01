"""Draws the toolbar icons (blue rounded square, white check). Needs Pillow:  python3 scripts/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw

BLUE = (26, 79, 214, 255)
OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(exist_ok=True)

S = 512  # draw large, then downscale for smooth edges
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(S * 0.22), fill=BLUE)
d.line([(S * 0.26, S * 0.52), (S * 0.43, S * 0.69), (S * 0.75, S * 0.33)], fill="white", width=int(S * 0.115), joint="curve")
for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(OUT / f"{size}.png")
print("icons written to", OUT)
