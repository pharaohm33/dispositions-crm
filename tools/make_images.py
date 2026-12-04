#!/usr/bin/env python3
"""Makes the small front-page image sizes (AVIF and WebP) from the big originals in img/.

    python3 tools/make_images.py

Needs Pillow with WebP and AVIF support. Run it again after replacing an original.
Originals: img/<name>-2400.jpg for the cards, img/hero-3840.jpg for the hero.
Output:    img/<name>-480|800|1200.(avif|webp) and img/hero-960|1920|2560.(avif|webp).
The 1200 px JPEGs stay as the fallback for very old browsers.
"""
import os
import sys

from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
IMG = os.path.join(ROOT, "img")
CARDS = ["single-family", "multifamily", "land", "lots", "wholesalers", "builders", "buyers"]
CARD_WIDTHS = [480, 800, 1200]
HERO_WIDTHS = [960, 1920, 2560]
WEBP_Q, AVIF_Q = 78, 52          # the hero is covered by a dark gradient, so it takes a lower quality still


def save_sizes(src_path, stem, widths, wq, aq):
    src = Image.open(src_path).convert("RGB")
    for w in widths:
        im = src.resize((w, round(src.height * w / src.width)), Image.LANCZOS)
        base = os.path.join(IMG, "%s-%d" % (stem, w))
        im.save(base + ".webp", "WEBP", quality=wq, method=6)
        im.save(base + ".avif", "AVIF", quality=aq, speed=4)
        print("%-28s webp %4d KB   avif %4d KB" % (os.path.basename(base), os.path.getsize(base + ".webp") // 1024, os.path.getsize(base + ".avif") // 1024))


def main():
    for name in CARDS:
        save_sizes(os.path.join(IMG, name + "-2400.jpg"), name, CARD_WIDTHS, WEBP_Q, AVIF_Q)
    save_sizes(os.path.join(IMG, "hero-3840.jpg"), "hero", HERO_WIDTHS, WEBP_Q - 8, AVIF_Q - 8)


if __name__ == "__main__":
    sys.exit(main())
