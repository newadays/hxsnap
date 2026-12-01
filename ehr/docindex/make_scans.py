"""Render the synthetic scanned documents in ehr/scans/<key>/*.txt as scanned PDFs.

Synthetic data only: every document is hand-written for a test patient, with invented people
and facilities. Each page is drawn as an image and degraded the way scans are (fax resolution
and noise, skew, a received stamp, handwriting on a printed form), then saved as an image-only
PDF with no text layer, so the text can only be had by OCR.

    docker compose run --rm docindex python make_scans.py      # writes ehr/.cache/scans/

Reproducible: the noise is seeded from the file name.
"""
import glob
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

SRC = os.environ.get("SCANS_SRC", "/scans")
OUT = os.environ.get("SCANS_OUT", "/out")
W, H = 1700, 2200  # US letter at 200 dpi
MARGIN = 150


def font(names, size):
    for n in names:
        for path in glob.glob(f"/usr/share/fonts/**/{n}", recursive=True):
            return ImageFont.truetype(path, size)
    raise SystemExit(f"no font among {names}: install fonts-urw-base35 and fonts-dejavu-core")


MONO = lambda s: font(["NimbusMonoPS-Regular.otf", "NimbusMonoPS-Regular.t1", "DejaVuSansMono.ttf"], s)
SANS = lambda s: font(["NimbusSans-Regular.otf", "NimbusSans-Regular.t1", "DejaVuSans.ttf"], s)
BOLD = lambda s: font(["NimbusSans-Bold.otf", "NimbusSans-Bold.t1", "DejaVuSans-Bold.ttf"], s)
SERIF = lambda s: font(["NimbusRoman-Regular.otf", "NimbusRoman-Regular.t1", "DejaVuSerif.ttf"], s)
HAND = lambda s: font(["Z003-MediumItalic.otf", "Z003-MediumItalic.t1", "DejaVuSerif-Italic.ttf"], s)


def parse(path):
    head, _, body = open(path).read().partition("\n\n")
    meta = dict(line.split(": ", 1) for line in head.splitlines() if ": " in line)
    return meta, [p.strip("\n") for p in body.split("---page---")]


def blank():
    return Image.new("L", (W, H), 255)


def fax(img, rnd, header, n, total):
    """Fax look: a header line, low vertical resolution, speckle, 1-bit."""
    d = ImageDraw.Draw(img)
    d.text((60, 30), f"{header}   P.{n}/{total}", font=MONO(26), fill=0)
    img = img.resize((W, H // 2)).resize((W, H))  # 100 dpi vertical, as a standard-mode fax
    px = img.load()
    for _ in range(9000):
        px[rnd.randrange(W), rnd.randrange(H)] = 0
    img = img.point(lambda v: 0 if v < 150 else 255, "1").convert("L")
    return skew(img, rnd, 0.9)


def skew(img, rnd, most):
    return img.rotate(rnd.uniform(-most, most), resample=Image.BICUBIC, expand=False, fillcolor=255)


def typed(text, f, line=44):
    img = blank()
    d = ImageDraw.Draw(img)
    y = MARGIN
    for row in text.splitlines():
        d.text((MARGIN, y), row, font=f, fill=20)
        y += line
    return img


def stamp(img, rnd, text):
    """A rectangular received stamp, rotated, in faded ink."""
    s = Image.new("L", (760, 120), 255)
    d = ImageDraw.Draw(s)
    d.rectangle([4, 4, 755, 115], outline=70, width=6)
    d.text((30, 30), text, font=BOLD(46), fill=70)
    s = s.rotate(rnd.uniform(-9, -5), expand=True, fillcolor=255)
    img.paste(Image.composite(s, img.crop((880, 230, 880 + s.width, 230 + s.height)), ImageOps.invert(s).point(lambda v: 255 if v > 40 else 0)), (880, 230))
    return img


def form(meta, page, rnd):
    """A printed questionnaire: labels and boxes typed, answers and ticks handwritten."""
    img = blank()
    d = ImageDraw.Draw(img)
    d.text((MARGIN, 110), meta.get("facility", ""), font=SANS(34), fill=40)
    d.text((MARGIN, 160), meta.get("title", ""), font=BOLD(48), fill=10)
    y = 270
    for row in page.splitlines():
        label, _, answer = row.partition(" :: ")
        box = label.startswith("[")
        tick = label.startswith("[x]")
        label = label[3:].strip() if box else label
        x = MARGIN
        if box:
            d.rectangle([x, y + 6, x + 34, y + 40], outline=30, width=3)
            if tick:  # a handwritten check mark
                d.line([(x + 4, y + 22), (x + 14, y + 38), (x + 40, y - 2)], fill=25, width=5)
            x += 56
        d.text((x, y), label + ":", font=SANS(34), fill=20)
        ax = max(x + d.textlength(label + ":", font=SANS(34)) + 30, 860)
        d.line([(ax - 10, y + 44), (W - MARGIN, y + 44)], fill=150, width=2)
        d.text((ax + rnd.randint(-6, 6), y - 10 + rnd.randint(-4, 4)), answer, font=HAND(rnd.choice([44, 46, 48])), fill=35)
        y += 112
    img = img.filter(ImageFilter.GaussianBlur(0.8))
    return skew(img, rnd, 1.4)


def render(path):
    meta, pages = parse(path)
    rnd = random.Random(os.path.basename(path))
    style = meta.get("style", "letter")
    out = []
    for n, page in enumerate(pages, 1):
        if style == "form":
            img = form(meta, page, rnd)
        elif style == "fax":
            img = fax(typed(page, MONO(34), 46), rnd, meta.get("fax_header", "FAX"), n, len(pages))
        else:
            img = typed(page, SERIF(36), 50)
            if meta.get("stamp") and n == 1:
                img = stamp(img, rnd, meta["stamp"])
            img = skew(img.filter(ImageFilter.GaussianBlur(0.6)), rnd, 2.2)
        out.append(img.convert("RGB"))
    key = os.path.basename(os.path.dirname(path))
    dest = os.path.join(OUT, key, os.path.basename(path)[:-4] + ".pdf")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    out[0].save(dest, save_all=True, append_images=out[1:], resolution=200, quality=70)
    print(f"{dest}: {len(out)} page(s), {os.path.getsize(dest) // 1024} KB")


if __name__ == "__main__":
    files = sorted(glob.glob(os.path.join(SRC, "*", "*.txt")))
    if not files:
        sys.exit(f"no documents in {SRC}")
    for f in files:
        render(f)
