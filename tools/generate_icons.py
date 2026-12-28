"""Generate extension icons (requires Pillow: pip install pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(exist_ok=True)
for size in (16, 48, 128):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = size / 128
    d.rounded_rectangle([4*s, 4*s, 124*s, 124*s], radius=24*s, fill=(13, 148, 136, 255))
    d.ellipse([26*s, 26*s, 102*s, 102*s], outline=(255, 255, 255, 255), width=max(2, int(7*s)))
    d.line([(26*s, 64*s), (102*s, 64*s)], fill=(255, 255, 255, 255), width=max(2, int(6*s)))
    d.ellipse([48*s, 26*s, 80*s, 102*s], outline=(255, 255, 255, 255), width=max(2, int(6*s)))
    img.save(OUT / f"icon{size}.png")
print("icons written to", OUT)
