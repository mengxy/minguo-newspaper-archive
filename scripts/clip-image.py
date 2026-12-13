#!/usr/bin/env python3
"""
Fast local image helper for newspaper clip localization & cropping (Pillow):
- dims:    read source image pixel dimensions
- crop:    lossless crop from source image by normalized [ymin, xmin, ymax, xmax] (0..1000)
- overlay: crop full page or local region, resize cleanly, draw 0..1000 red coordinate grid
           and optional semi-transparent highlight boxes (CURRENT / CORE / FINAL_CROP)
"""
import argparse
import json
import math
from PIL import Image, ImageDraw, ImageFont

Image.MAX_IMAGE_PIXELS = None


def load_font(size):
    candidates = [
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNSMono.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for font_path in candidates:
        try:
            return ImageFont.truetype(font_path, size)
        except Exception:
            continue
    return ImageFont.load_default()


def draw_dashed_line(draw, p1, p2, fill, width=1, dash=10, gap=8):
    x1, y1 = p1
    x2, y2 = p2
    dist = math.hypot(x2 - x1, y2 - y1)
    if dist <= 0:
        return
    dx = (x2 - x1) / dist
    dy = (y2 - y1) / dist
    pos = 0.0
    while pos < dist:
        end = min(pos + dash, dist)
        draw.line(
            [(x1 + dx * pos, y1 + dy * pos), (x1 + dx * end, y1 + dy * end)],
            fill=fill,
            width=width,
        )
        pos += dash + gap


def draw_label(draw, text, cx, cy, font, fg=(220, 38, 38, 255), bg=(255, 255, 255, 228)):
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    pad_x, pad_y = 4, 2
    x0 = int(round(cx - tw / 2 - pad_x))
    y0 = int(round(cy - th / 2 - pad_y))
    x1 = int(round(cx + tw / 2 + pad_x))
    y1 = int(round(cy + th / 2 + pad_y))
    draw.rectangle([x0, y0, x1, y1], fill=bg)
    draw.text((x0 + pad_x - bbox[0], y0 + pad_y - bbox[1]), text, fill=fg, font=font)


def cmd_dims(args):
    with Image.open(args.input) as im:
        print(json.dumps({"width": im.width, "height": im.height}))


def cmd_crop(args):
    y1, x1, y2, x2 = [float(v) for v in args.box.split(",")]
    with Image.open(args.input) as im:
        W, H = im.size
        px1 = max(0, min(W - 1, int(round((x1 / 1000.0) * W))))
        py1 = max(0, min(H - 1, int(round((y1 / 1000.0) * H))))
        px2 = max(px1 + 2, min(W, int(round((x2 / 1000.0) * W))))
        py2 = max(py1 + 2, min(H, int(round((y2 / 1000.0) * H))))
        cropped = im.crop((px1, py1, px2, py2)).convert("RGB")
        if args.max_width and cropped.width > args.max_width:
            nh = max(1, int(round(cropped.height * (args.max_width / cropped.width))))
            cropped = cropped.resize((args.max_width, nh), Image.Resampling.LANCZOS)
        cropped.save(args.output, "JPEG", quality=args.quality)
        print(
            json.dumps(
                {
                    "width": cropped.width,
                    "height": cropped.height,
                    "src_width": W,
                    "src_height": H,
                }
            )
        )


def cmd_overlay(args):
    with Image.open(args.input) as im:
        src_w, src_h = im.size
        if args.region:
            ry1, rx1, ry2, rx2 = [float(v) for v in args.region.split(",")]
            px1 = max(0, min(src_w - 1, int(round((rx1 / 1000.0) * src_w))))
            py1 = max(0, min(src_h - 1, int(round((ry1 / 1000.0) * src_h))))
            px2 = max(px1 + 2, min(src_w, int(round((rx2 / 1000.0) * src_w))))
            py2 = max(py1 + 2, min(src_h, int(round((ry2 / 1000.0) * src_h))))
            work = im.crop((px1, py1, px2, py2)).convert("RGBA")
        else:
            work = im.convert("RGBA")

        if args.max_width and work.width > args.max_width:
            nh = max(1, int(round(work.height * (args.max_width / work.width))))
            work = work.resize((args.max_width, nh), Image.Resampling.LANCZOS)
        elif args.min_width and work.width < args.min_width:
            scale = min(2.0, args.min_width / max(1, work.width))
            nw = max(1, int(round(work.width * scale)))
            nh = max(1, int(round(work.height * scale)))
            work = work.resize((nw, nh), Image.Resampling.LANCZOS)

        W, H = work.size
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        font_size = max(14, min(24, int(round(W / 75))))
        small_font = load_font(max(12, font_size - 3))
        font = load_font(font_size)

        if not args.no_grid:
            step = args.grid_step or 100
            for v in range(step, 1000, step):
                y = (v / 1000.0) * H
                x = (v / 1000.0) * W
                is_major = v % 100 == 0
                if is_major:
                    draw.line([(0, y), (W, y)], fill=(220, 38, 38, 95), width=2)
                    draw.line([(x, 0), (x, H)], fill=(220, 38, 38, 95), width=2)
                    draw_label(draw, f"y{v}", 34, y, font)
                    draw_label(draw, f"y{v}", W - 34, y, font)
                    draw_label(draw, f"x{v}", x, 16, font)
                    draw_label(draw, f"x{v}", x, H - 16, font)
                else:
                    draw_dashed_line(draw, (0, y), (W, y), fill=(220, 38, 38, 70), width=1, dash=8, gap=8)
                    draw_dashed_line(draw, (x, 0), (x, H), fill=(220, 38, 38, 70), width=1, dash=8, gap=8)

            if step >= 100:
                for edge in (50, 950):
                    ey = (edge / 1000.0) * H
                    ex = (edge / 1000.0) * W
                    draw_dashed_line(draw, (0, ey), (W, ey), fill=(220, 38, 38, 95), width=1, dash=8, gap=6)
                    draw_dashed_line(draw, (ex, 0), (ex, H), fill=(220, 38, 38, 95), width=1, dash=8, gap=6)
                    draw_label(draw, f"y{edge}", 32, ey, small_font)
                    draw_label(draw, f"x{edge}", ex, 38, small_font)

        if args.boxes_json:
            boxes = json.loads(args.boxes_json)
            color_map = {
                "blue": ((37, 99, 235, 235), (37, 99, 235, 26)),
                "green": ((22, 163, 74, 245), (22, 163, 74, 22)),
                "red": ((220, 38, 38, 240), (220, 38, 38, 22)),
                "orange": ((234, 88, 12, 240), (234, 88, 12, 22)),
            }
            stroke_w = max(3, int(round(W / 380)))
            for item in boxes:
                by1, bx1, by2, bx2 = item["box"]
                stroke, fill = color_map.get(item.get("color", "blue"), color_map["blue"])
                rx1 = int(round((bx1 / 1000.0) * W))
                ry1 = int(round((by1 / 1000.0) * H))
                rx2 = int(round((bx2 / 1000.0) * W))
                ry2 = int(round((by2 / 1000.0) * H))
                draw.rectangle([rx1, ry1, rx2, ry2], fill=fill, outline=stroke, width=stroke_w)
                if item.get("label"):
                    label_y = ry1 - 14 if ry1 >= 30 else min(H - 18, ry1 + 16)
                    draw_label(
                        draw,
                        item["label"],
                        min(W - 60, max(60, (rx1 + rx2) / 2)),
                        label_y,
                        font,
                        fg=stroke,
                        bg=(255, 255, 255, 238),
                    )

        merged = Image.alpha_composite(work, overlay).convert("RGB")
        merged.save(args.output, "JPEG", quality=args.quality)
        print(json.dumps({"width": W, "height": H, "src_width": src_w, "src_height": src_h}))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_dims = sub.add_parser("dims")
    p_dims.add_argument("input")

    p_crop = sub.add_parser("crop")
    p_crop.add_argument("input")
    p_crop.add_argument("output")
    p_crop.add_argument("--box", required=True)
    p_crop.add_argument("--max-width", type=int, default=1400)
    p_crop.add_argument("--quality", type=int, default=88)

    p_ov = sub.add_parser("overlay")
    p_ov.add_argument("input")
    p_ov.add_argument("output")
    p_ov.add_argument("--region", default="")
    p_ov.add_argument("--max-width", type=int, default=2200)
    p_ov.add_argument("--min-width", type=int, default=0)
    p_ov.add_argument("--grid-step", type=int, default=100)
    p_ov.add_argument("--no-grid", action="store_true")
    p_ov.add_argument("--boxes-json", default="")
    p_ov.add_argument("--quality", type=int, default=86)

    args = parser.parse_args()
    if args.cmd == "dims":
        cmd_dims(args)
    elif args.cmd == "crop":
        cmd_crop(args)
    elif args.cmd == "overlay":
        cmd_overlay(args)


if __name__ == "__main__":
    main()
