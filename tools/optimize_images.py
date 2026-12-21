"""Optimise the images of this site in place (same file names, so no links change).

Needs Pillow and numpy:  pip install pillow numpy

Rules (chosen to keep changes visually transparent at 200% zoom):
  * JPEG wider than 1600 px -> resized (never below 1200 px wide, 2400 px tall) and re-encoded q82 (EXIF/GPS dropped, ICC -> sRGB)
  * PNG data stored under a .jpg/.jpeg name -> real JPEG q90 4:4:4 (same dimensions)
  * PNG screenshot > 60 KB -> 256-colour palette PNG, only if the measured error stays tiny
  * other JPEGs with EXIF / Photoshop / comment segments -> those segments removed losslessly (pixels untouched)

Usage (from the repository root):
  python3 tools/optimize_images.py .            # dry run: only print what would change
  python3 tools/optimize_images.py . --apply    # rewrite the files in place
Add `--report <file.json>` to save the per-file result.
Run it after uploading new photos; run it again any time, files that are already
optimised are left alone. Commit the result.
"""
import io
import json
import os
import sys

import numpy as np
from PIL import Image, ImageCms, ImageOps

Image.MAX_IMAGE_PIXELS = None
# Article column is ~770 CSS px wide; 1600 px covers 2x retina displays.
MAX_WIDTH = 1600
MAX_HEIGHT = 2400
MIN_WIDTH = 1200
JPEG_QUALITY = 82
ART_JPEG_QUALITY = 90
QUANT_MIN_BYTES = 60 * 1024
SKIP_NAMES = {"favicon.ico", "apple-touch-icon-144-precomposed.png", "icon.png", "main.scss", "2026-12-05-7851.webp"}
SRC = ImageCms.createProfile("sRGB")


def fit_scale(w, h):
    """Scale factor to bring an image inside MAX_WIDTH x MAX_HEIGHT without making it too narrow."""
    by_height = max(MAX_HEIGHT / h, MIN_WIDTH / w)  # a tall image may stay taller than MAX_HEIGHT
    return min(1.0, MAX_WIDTH / w, by_height) if w >= MIN_WIDTH else 1.0


def to_srgb(im):
    icc = im.info.get("icc_profile")
    rgb = im.convert("RGB")
    if not icc:
        return rgb, "no-icc"
    try:
        return ImageCms.profileToProfile(rgb, ImageCms.ImageCmsProfile(io.BytesIO(icc)), SRC, outputMode="RGB"), "icc->sRGB"
    except Exception as e:  # noqa: BLE001 - keep the original pixels if profiling fails
        print(f"    ! ICC conversion failed ({e}); keeping raw values")
        return rgb, "icc-error"


def strip_jpeg_metadata(data):
    """Return (clean_bytes, removed {segment: bytes}). Only APPn / COM segments are touched."""
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG")
    out = bytearray(data[:2])
    i, removed = 2, {}
    while i < len(data):
        if data[i] != 0xFF:
            raise ValueError("bad marker")
        marker = data[i + 1]
        if marker == 0xFF:  # fill byte
            i += 1
            continue
        if marker == 0xDA:  # SOS: entropy-coded data follows, copy verbatim
            out += data[i:]
            break
        seg_len = int.from_bytes(data[i + 2 : i + 4], "big")
        seg = data[i : i + 2 + seg_len]
        name = "COM" if marker == 0xFE else f"APP{marker - 0xE0}"
        keep = True
        if marker == 0xFE:
            keep = False
        elif 0xE0 <= marker <= 0xEF:
            if marker == 0xE0 and seg[4:9] in (b"JFIF\x00", b"JFIF "):
                keep = True
            elif marker == 0xE2 and seg[4:16] == b"ICC_PROFILE\x00":  # 12-byte signature
                keep = True
                name = "ICC"
            elif marker == 0xEE:
                keep = True
                name = "Adobe"
            else:
                keep = False
        if keep:
            out += seg
        else:
            removed[name] = removed.get(name, 0) + len(seg)
        i += 2 + seg_len
    return bytes(out), removed


def quantized_png(im):
    """Return (bytes, mean_err, p99) or None if the palette version would be lossy enough to notice."""
    if im.mode in ("P", "L", "LA", "1", "I;16"):
        return None
    rgba = im.convert("RGBA")
    q = rgba.quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
    buf = io.BytesIO()
    q.save(buf, "PNG", optimize=True)
    back = Image.open(io.BytesIO(buf.getvalue())).convert("RGBA")
    d = np.abs(np.asarray(rgba, dtype="int16") - np.asarray(back, dtype="int16"))
    return buf.getvalue(), float(d.mean()), float(np.percentile(d, 99)), int(d.max())


def process(rel, path):
    size = os.path.getsize(path)
    try:
        with Image.open(path) as probe:
            fmt, (w, h), mode = probe.format, probe.size, probe.mode
            has_icc = "icc_profile" in probe.info
    except Image.UnidentifiedImageError:
        return None, None
    ext = os.path.splitext(path)[1].lower()
    if rel.split("/")[-1] in SKIP_NAMES or ext not in (".jpg", ".jpeg", ".png") or size < 20 * 1024:
        return None, None
    info = {"file": rel, "before": size, "fmt": fmt, "size": f"{w}x{h}", "action": "skip", "after": size}

    data = open(path, "rb").read()

    # 1) oversized JPEG -> resize + re-encode.
    #    Scale only matters when the image is really oversized (>=10% above the limits); a 1707px-wide
    #    photo must not be re-encoded just to reach 1600px. Never shrink narrower than MIN_WIDTH so that
    #    tall infographics keep their legibility in the ~770px-wide article column.
    if fmt == "JPEG":
        scale = fit_scale(w, h)
        if scale <= 0.9:
            im = ImageOps.exif_transpose(Image.open(path))  # honour EXIF orientation
            ow, oh = im.size
            scale = fit_scale(ow, oh)
            rgb, note = to_srgb(im)
            rgb = rgb.resize((round(ow * scale), round(oh * scale)), Image.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, "JPEG", quality=JPEG_QUALITY, subsampling=4, optimize=True, progressive=True)
            out = buf.getvalue()
            if len(out) < size * 0.75:
                info.update(action="resize+reencode", size=f"{rgb.size[0]}x{rgb.size[1]}", quality=JPEG_QUALITY, note=note)
                info["after"] = len(out)
                return info, out
            info["note"] = "re-encode would not save enough"

    # 2) PNG hidden behind a .jpg name -> real JPEG
    if fmt == "PNG" and ext in (".jpg", ".jpeg"):
        rgb, note = to_srgb(Image.open(path))
        buf = io.BytesIO()
        rgb.save(buf, "JPEG", quality=ART_JPEG_QUALITY, subsampling=0, optimize=True, progressive=True)
        out = buf.getvalue()
        info.update(action="png-as-jpg -> jpeg", quality=ART_JPEG_QUALITY, note=note)
        info["after"] = len(out)
        return info, out

    # 3) PNG screenshot -> palette PNG when it is indistinguishable
    if fmt == "PNG" and size > QUANT_MIN_BYTES:
        res = quantized_png(Image.open(path))
        if res and res[1] <= 3 and res[2] <= 24:
            out, mean, p99, mx = res
            info.update(action="quantize-256", mean_err=round(mean, 2), p99_err=p99, max_err=mx)
            info["after"] = len(out)
            return info, out
        info["note"] = "quantization rejected"
        return info, None

      # 4) JPEG: lossless removal of metadata (EXIF, GPS, XMP, Photoshop, comments)
    if fmt == "JPEG":
        try:
            out, removed = strip_jpeg_metadata(data)
        except ValueError as e:
            return info, None
        if removed:
            info.update(action="strip metadata", removed=removed)
            info["after"] = len(out)
            return info, out
    return info, None


def main():
    root = sys.argv[1]
    args = sys.argv[2:]
    apply = "--apply" in args
    report = args[args.index("--report") + 1] if "--report" in args else None
    rows, total_before, total_after = [], 0, 0
    for sub in ("assets", "images"):
        for dp, _, names in os.walk(os.path.join(root, sub)):
            for n in sorted(names):
                rel = os.path.relpath(os.path.join(dp, n), root)
                info, out = process(rel, os.path.join(dp, n))
                if info is None:
                    continue
                rows.append(info)
                total_before += info["before"]
                total_after += info["after"]
                if out and apply:
                    with open(os.path.join(dp, n), "wb") as f:
                        f.write(out)
    rows.sort(key=lambda r: -(r["before"] - r["after"]))
    print(f"{'file':<48}{'action':<22}{'before':>10}{'after':>10}  detail")
    for r in rows:
        detail = {k: v for k, v in r.items() if k not in ("file", "before", "after", "action")}
        print(f"{r['file']:<48}{r['action']:<22}{r['before']/1024:>8.0f}KB{r['after']/1024:>8.0f}KB  {detail if r['action'] != 'skip' else ''}")
    print(f"\nTOTAL {total_before/1e6:.2f} MB -> {total_after/1e6:.2f} MB  ({100*(1-total_after/total_before):.0f}% smaller), {'APPLIED' if apply else 'dry run'}")
    if report:
        with open(report, "w", encoding="utf-8") as f:
            json.dump({"apply": apply, "total_before": total_before, "total_after": total_after, "files": rows}, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
