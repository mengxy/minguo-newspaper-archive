#!/usr/bin/env python3
"""
Adaptive historical newspaper scan contrast enhancer (Scheme B + 3-layer guardrails).

Usage:
  python3 scripts/enhance-scan.py <source_path> <dest_path>

Outputs a single JSON object to stdout describing the decision and before/after stats.
Never modifies <source_path>. Only writes <dest_path> when action == "enhanced".
"""
import json
import os
import sys
from PIL import Image, ImageFilter, ImageStat

VERSION = "v1-B"


def crop_interior(im):
    w, h = im.size
    if w >= 600 and h >= 600:
        mx, my = int(w * 0.08), int(h * 0.08)
        return im.crop((mx, my, w - mx, h - my))
    if w >= 200 and h >= 200:
        mx, my = int(w * 0.03), int(h * 0.03)
        return im.crop((mx, my, w - mx, h - my))
    return im


def measure_gray_stats(im):
    inner = crop_interior(im).convert("L")
    hist = inner.histogram()
    total = max(1, sum(hist))

    def pct(q):
        target = total * q
        acc = 0
        for i, c in enumerate(hist):
            acc += c
            if acc >= target:
                return i
        return 255

    black_ratio = sum(hist[:4]) / total
    white_ratio = sum(hist[252:]) / total
    stat = ImageStat.Stat(inner)

    return {
        "p01": pct(0.001),
        "p05": pct(0.005),
        "p1": pct(0.01),
        "p5": pct(0.05),
        "p50": pct(0.50),
        "p85": pct(0.85),
        "p90": pct(0.90),
        "p96": pct(0.96),
        "mean": round(stat.mean[0], 1),
        "std": round(stat.stddev[0], 1),
        "blackRatio": round(black_ratio, 4),
        "whiteRatio": round(white_ratio, 4),
    }


def is_meaningfully_colored(im):
    if im.mode not in ("RGB", "RGBA"):
        return False
    thumb = im.convert("RGB")
    thumb.thumbnail((160, 160))
    pixels = list(thumb.getdata())
    if not pixels:
        return False
    diff_sum = sum(abs(r - g) + abs(g - b) for r, g, b in pixels)
    return (diff_sum / len(pixels)) > 8.0


def build_levels_lut(in_black, in_white, out_black=0, out_white=255, gamma=1.0):
    span = max(1.0, float(in_white - in_black))
    out_span = float(out_white - out_black)
    lut = []
    for v in range(256):
        x = (v - in_black) / span
        if x < 0.0:
            x = 0.0
        elif x > 1.0:
            x = 1.0
        if gamma != 1.0:
            x = pow(x, gamma)
        y = int(round(out_black + x * out_span))
        lut.append(max(0, min(255, y)))
    return lut


def apply_tone_and_usm(im, lut, usm_params, preserve_color):
    radius, percent, threshold = usm_params
    if preserve_color:
        ycbcr = im.convert("YCbCr")
        y, cb, cr = ycbcr.split()
        y = y.point(lut)
        if percent > 0:
            y = y.filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=threshold))
        return Image.merge("YCbCr", (y, cb, cr)).convert("RGB")

    if im.mode == "L":
        out = im.point(lut)
    else:
        rgb = im.convert("RGB")
        out = rgb.point(lut * 3)

    if percent > 0:
        out = out.filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=threshold))
    return out


def process_scan(src_path, dest_path):
    im = Image.open(src_path)
    im.load()
    before = measure_gray_stats(im)

    # Layer 1: Pre-check guardrails
    if before["p85"] < 165 or before["p50"] < 135:
        return {
            "version": VERSION,
            "action": "skip",
            "tier": "GUARD_DARK_OR_INVERTED",
            "reason": f"跳过暗页/反色底片 (p50={before['p50']}, p85={before['p85']})",
            "before": before,
            "after": None,
        }

    # Tier classification using full-resolution interior p0.1 to avoid thin-stroke false positives
    if before["p01"] >= 80 and before["std"] < 48:
        tier = "SEVERE_FADED"
        in_black = min(before["p1"], before["p01"] + 15)
        in_white = max(before["p90"], in_black + 25)
        lut = build_levels_lut(in_black, in_white, out_black=14, out_white=252, gamma=1.28)
        usm = (1.0, 45, 4)
        desc = f"重度淡印平衡增强 [{in_black},{in_white}]→[14,252], γ=1.28, USM(1.0,45%)"
    elif (before["p01"] >= 35 and before["p50"] <= 230) or (before["p50"] <= 215 and before["p90"] <= 242):
        tier = "MILD_DULL"
        in_black = min(before["p05"], 45)
        in_white = max(before["p90"], 225)
        if in_white - in_black < 40:
            return {
                "version": VERSION,
                "action": "skip",
                "tier": "SKIP_OK",
                "reason": "动态范围已稳定，无需调整",
                "before": before,
                "after": None,
            }
        lut = build_levels_lut(in_black, in_white, out_black=12, out_white=250, gamma=1.08)
        usm = (0.8, 25, 5)
        desc = f"轻度灰底平衡增强 [{in_black},{in_white}]→[12,250], γ=1.08, USM(0.8,25%)"
    else:
        return {
            "version": VERSION,
            "action": "skip",
            "tier": "SKIP_OK",
            "reason": f"原图对比度已达标 (p0.1={before['p01']}, p50={before['p50']}, p90={before['p90']})",
            "before": before,
            "after": None,
        }

    preserve_color = is_meaningfully_colored(im)
    out = apply_tone_and_usm(im, lut, usm, preserve_color)

    # Layer 2: Post-verify & automatic rollback guardrails
    after = measure_gray_stats(out)
    rollback_reasons = []
    if after["std"] <= before["std"] + 1.0:
        rollback_reasons.append(f"对比度未提升 (std {before['std']}→{after['std']})")
    if after["p85"] < 200:
        rollback_reasons.append(f"纸面高光偏暗 (p85={after['p85']})")
    if after["p50"] < 155:
        rollback_reasons.append(f"整体版面偏暗 (p50={after['p50']})")
    if tier == "MILD_DULL" and after["p50"] < before["p50"] - 12:
        rollback_reasons.append(f"轻度校准导致纸底变暗 (p50 {before['p50']}→{after['p50']})")
    max_black = max(0.18, before["blackRatio"] * 4.0 + 0.06)
    if after["blackRatio"] > max_black:
        rollback_reasons.append(
            f"纯黑截断过多 (blackRatio {before['blackRatio']}→{after['blackRatio']} > {round(max_black, 3)})"
        )

    if rollback_reasons:
        return {
            "version": VERSION,
            "action": "rollback",
            "tier": tier,
            "reason": "自检回退: " + "; ".join(rollback_reasons),
            "before": before,
            "after": after,
        }

    os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
    tmp_path = f"{dest_path}.tmp.{os.getpid()}.jpg"
    save_kwargs = {"format": "JPEG", "quality": 92, "optimize": True}
    if out.mode == "RGB":
        save_kwargs["subsampling"] = 0
    out.save(tmp_path, **save_kwargs)
    os.replace(tmp_path, dest_path)

    return {
        "version": VERSION,
        "action": "enhanced",
        "tier": tier,
        "colorProtected": preserve_color,
        "reason": desc,
        "before": before,
        "after": after,
    }


def main():
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: enhance-scan.py <source_path> <dest_path>\n")
        sys.exit(2)
    src_path = sys.argv[1]
    dest_path = sys.argv[2]
    result = process_scan(src_path, dest_path)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
