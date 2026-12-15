#!/usr/bin/env python3
"""
Batch newspaper page OCR powered by PaddleOCR-VL 1.8 (PP-DocLayoutV4 + MLX VLM).

Reads a JSON manifest of page images, starts a single ephemeral `mlx_vlm.server`
(unless `--server-url` is provided), runs PaddleOCR-VL v1.8 once per page, cleans
repetition / pseudo-LaTeX artifacts, writes structured layout block caches, and
atomically writes the batch result JSON to `--output`.
"""

import argparse
import atexit
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def is_hf_model_cached(hf_home: Optional[str], model_id: str) -> bool:
    if os.path.isdir(model_id):
        return True
    base = Path(hf_home) if hf_home else (Path.home() / ".cache" / "huggingface")
    hub_dir = base / "hub" / f"models--{model_id.replace('/', '--')}" / "snapshots"
    if not hub_dir.is_dir():
        return False
    return any(p.is_dir() for p in hub_dir.iterdir())


def clean_block_text(raw: str, label: str = "") -> Tuple[str, bool]:
    """
    Clean PaddleOCR-VL artifacts on historical newspaper scans:
    1. Drop progressive pseudo-formula hallucinations (e.g. \\frac{1}{2} \\frac{1}{3} ...).
    2. Unwrap unnecessary $$\\text{...}$$ wrappers around plain CJK text.
    3. Truncate degenerative n-gram repetition tails while preserving valid text.
    Returns (cleaned_text, was_trimmed).
    """
    if not raw:
        return "", False

    text = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return "", False

    trimmed = False

    # 1. Detect progressive \frac{a}{b} hallucination loops on blurry strips
    if len(re.findall(r"\\frac\s*\{", text)) >= 4:
        return "", True

    # 2. Unwrap $$ \text{...} $$ or $ \text{...} $ when the content is plain text
    text = re.sub(
        r"\$\$?\s*\\text\{([^{}]{1,120})\}\s*\$\$?",
        lambda m: m.group(1).strip(),
        text,
    )

    # 3. Collapse excessive blank lines
    text = re.sub(r"\n{3,}", "\n\n", text)

    # 4. Truncate degenerative n-gram repetition (period 2..48 chars repeated >= 4 times)
    #    Check from shorter to longer periods so compact loops like "五 期 五 期..." are caught cleanly.
    compact_patterns = [
        # Same token/phrase separated by spaces/newlines repeated >= 4 times
        re.compile(r"(.{2,36}?)(?:[\s,，、。；;]*\1){3,}", re.DOTALL),
    ]
    for pat in compact_patterns:
        while True:
            m = pat.search(text)
            if not m:
                break
            unit = m.group(1)
            # Ignore benign punctuation/ellipsis or pure dashes/digits that aren't long loops
            if len(m.group(0)) < 16:
                break
            # Replace repeated span with a single occurrence and truncate if it was a tail loop
            start, end = m.span()
            if end >= len(text) - 24:
                text = text[:start] + unit.strip()
                trimmed = True
                break
            else:
                text = text[:start] + unit + text[end:]
                trimmed = True

    # 5. Strip lone replacement char or stray punctuation-only noise
    stripped = text.strip()
    if stripped in ("", "\ufffd", "-", "—", ".", "。", "、", ",", "|"):
        return "", trimmed

    # Normalize multiple replacement characters
    stripped = re.sub(r"\ufffd+", "", stripped).strip()
    return stripped, trimmed


def format_blocks_to_text(blocks: List[Dict[str, Any]]) -> Tuple[str, int, int]:
    """
    Assemble ordered PP-DocLayoutV4 blocks into clean readable transcript text.
    Returns (formatted_text, kept_blocks_count, trimmed_blocks_count).
    """
    lines: List[str] = []
    kept = 0
    trimmed_count = 0

    for b in blocks:
        label = str(b.get("label") or "")
        if label in ("image", "figure", "chart"):
            lines.append("[版面插图]")
            kept += 1
            continue

        content = str(b.get("text") or "").strip()
        if b.get("trimmed_repetition"):
            trimmed_count += 1
        if not content:
            continue

        if label in ("doc_title", "paragraph_title"):
            # Flatten internal newlines inside a title block
            title_one_line = re.sub(r"\s+", " ", content).strip()
            if title_one_line:
                lines.append(f"## {title_one_line}")
                kept += 1
        else:
            lines.append(content)
            kept += 1

    return "\n\n".join(lines).strip(), kept, trimmed_count


def normalize_bbox_1000(bbox: List[Any], width: int, height: int) -> Optional[List[int]]:
    if not isinstance(bbox, (list, tuple)) or len(bbox) < 4 or width <= 0 or height <= 0:
        return None
    try:
        x1, y1, x2, y2 = [float(v) for v in bbox[:4]]
    except (TypeError, ValueError):
        return None
    return [
        max(0, min(1000, int(round(x1 * 1000.0 / width)))),
        max(0, min(1000, int(round(y1 * 1000.0 / height)))),
        max(0, min(1000, int(round(x2 * 1000.0 / width)))),
        max(0, min(1000, int(round(y2 * 1000.0 / height)))),
    ]


def atomic_write_json(target_path: str, payload: Any) -> None:
    target = Path(target_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, target)


class EphemeralMlxServer:
    def __init__(
        self,
        mlx_python: str,
        model_id: str,
        port: int,
        max_num_seqs: int,
        hf_home: Optional[str],
        offline: bool,
        log_path: Optional[str] = None,
    ):
        self.mlx_python = mlx_python
        self.model_id = model_id
        self.port = port
        self.max_num_seqs = max_num_seqs
        self.hf_home = hf_home
        self.offline = offline
        self.log_path = log_path
        self.proc: Optional[subprocess.Popen] = None
        self._log_file = None

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/v1"

    def start(self, timeout_s: float = 120.0) -> None:
        env = os.environ.copy()
        for k in ("ALL_PROXY", "all_proxy"):
            env.pop(k, None)
        env["NO_PROXY"] = "127.0.0.1,localhost"
        env["no_proxy"] = "127.0.0.1,localhost"
        if self.hf_home:
            env["HF_HOME"] = self.hf_home
        if self.offline:
            env["HF_HUB_OFFLINE"] = "1"
            for k in ("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"):
                env.pop(k, None)

        if self.log_path:
            Path(self.log_path).parent.mkdir(parents=True, exist_ok=True)
            self._log_file = open(self.log_path, "w", encoding="utf-8")
            stdout_target = self._log_file
        else:
            stdout_target = subprocess.DEVNULL

        cmd = [
            self.mlx_python,
            "-m",
            "mlx_vlm.server",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "--model",
            self.model_id,
            "--max-num-seqs",
            str(self.max_num_seqs),
        ]
        self.proc = subprocess.Popen(
            cmd,
            env=env,
            stdout=stdout_target,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )

        # Wait until /health reports model_ready == True
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        t0 = time.time()
        while time.time() - t0 < timeout_s:
            if self.proc.poll() is not None:
                tail = self._read_log_tail()
                raise RuntimeError(
                    f"mlx_vlm.server exited early (code={self.proc.returncode}). {tail}"
                )
            try:
                with opener.open(f"http://127.0.0.1:{self.port}/health", timeout=2) as resp:
                    data = json.loads(resp.read().decode("utf-8", "ignore"))
                    if data.get("model_ready") is True:
                        sys.stderr.write(
                            f"[paddleocr-vl] mlx_vlm.server ready on :{self.port} in {time.time() - t0:.2f}s ({self.model_id})\n"
                        )
                        sys.stderr.flush()
                        return
                    failures = data.get("preload_failures") or {}
                    if failures:
                        raise RuntimeError(f"mlx_vlm.server preload failed: {failures}")
            except RuntimeError:
                raise
            except Exception:
                pass
            time.sleep(0.4)

        tail = self._read_log_tail()
        self.stop()
        raise TimeoutError(f"mlx_vlm.server failed to become ready within {timeout_s}s. {tail}")

    def _read_log_tail(self) -> str:
        if not self.log_path or not os.path.exists(self.log_path):
            return ""
        try:
            with open(self.log_path, "r", encoding="utf-8", errors="ignore") as f:
                lines = f.readlines()[-15:]
            return "Log tail:\n" + "".join(lines).strip()
        except Exception:
            return ""

    def stop(self) -> None:
        if self.proc is not None:
            proc = self.proc
            self.proc = None
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except Exception:
                try:
                    proc.terminate()
                except Exception:
                    pass
            try:
                proc.wait(timeout=5)
            except Exception:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
        if self._log_file is not None:
            try:
                self._log_file.close()
            except Exception:
                pass
            self._log_file = None


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Batch PaddleOCR-VL 1.8 newspaper OCR worker")
    p.add_argument("--manifest", required=True, help="Input JSON manifest path")
    p.add_argument("--output", required=True, help="Output JSON results path")
    p.add_argument("--mlx-python", default="", help="Python binary with mlx-vlm installed")
    p.add_argument("--server-url", default="", help="Existing mlx-vlm-server /v1 URL (skips spawning)")
    p.add_argument(
        "--model",
        default="mlx-community/PaddleOCR-VL-1.8-8bit",
        help="MLX VLM model repo id or local path",
    )
    p.add_argument("--repetition-penalty", type=float, default=1.05)
    p.add_argument("--max-new-tokens", type=int, default=1536)
    p.add_argument("--concurrency", type=int, default=2)
    p.add_argument("--max-num-seqs", type=int, default=4)
    p.add_argument("--hf-home", default="")
    p.add_argument("--pdx-home", default="")
    p.add_argument("--server-log", default="")
    p.add_argument("--startup-timeout", type=float, default=120.0)
    return p.parse_args()


def main() -> int:
    args = parse_args()

    # Ensure localhost calls never route through SOCKS/HTTP proxies
    for k in ("ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"):
        os.environ.pop(k, None)
    os.environ["NO_PROXY"] = "127.0.0.1,localhost"
    os.environ["no_proxy"] = "127.0.0.1,localhost"
    os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
    if args.hf_home:
        os.environ["HF_HOME"] = args.hf_home
    if args.pdx_home:
        os.environ["PADDLE_PDX_CACHE_HOME"] = args.pdx_home

    with open(args.manifest, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    pages = manifest.get("pages") or []
    if not pages:
        atomic_write_json(args.output, {"model": args.model, "results": []})
        return 0

    ephemeral_server: Optional[EphemeralMlxServer] = None
    server_url = (args.server_url or "").strip()

    def cleanup(*_unused):
        if ephemeral_server is not None:
            ephemeral_server.stop()

    atexit.register(cleanup)

    def handle_signal(signum, _frame):
        cleanup()
        sys.exit(128 + signum)

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        if not server_url:
            if not args.mlx_python or not os.path.exists(args.mlx_python):
                raise FileNotFoundError(f"MLX Python not found: {args.mlx_python}")
            port = pick_free_port()
            offline = is_hf_model_cached(args.hf_home or os.environ.get("HF_HOME"), args.model)
            ephemeral_server = EphemeralMlxServer(
                mlx_python=args.mlx_python,
                model_id=args.model,
                port=port,
                max_num_seqs=max(1, args.max_num_seqs),
                hf_home=args.hf_home or os.environ.get("HF_HOME"),
                offline=offline,
                log_path=args.server_log or None,
            )
            ephemeral_server.start(timeout_s=args.startup_timeout)
            server_url = ephemeral_server.base_url

        t_init = time.time()
        from paddleocr import PaddleOCRVL

        pipeline = PaddleOCRVL(
            pipeline_version="v1.8",
            vl_rec_backend="mlx-vlm-server",
            vl_rec_server_url=server_url,
            vl_rec_api_model_name=args.model,
            vl_rec_max_concurrency=max(1, args.concurrency),
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
        )
        sys.stderr.write(
            f"[paddleocr-vl] Pipeline v1.8 ready in {time.time() - t_init:.2f}s (pages={len(pages)})\n"
        )
        sys.stderr.flush()

        results: List[Dict[str, Any]] = []

        for idx, item in enumerate(pages, start=1):
            key = str(item.get("key") or f"page_{idx}")
            image_path = str(item.get("image_path") or "")
            layout_output_path = str(item.get("layout_output_path") or "")

            t_page = time.time()
            try:
                if not image_path or not os.path.exists(image_path):
                    raise FileNotFoundError(f"Image not found: {image_path}")

                with Image.open(image_path) as im:
                    img_w, img_h = im.size

                predict_kwargs: Dict[str, Any] = {}
                if args.repetition_penalty and args.repetition_penalty > 1.0:
                    predict_kwargs["repetition_penalty"] = args.repetition_penalty
                if args.max_new_tokens and args.max_new_tokens > 0:
                    predict_kwargs["max_new_tokens"] = args.max_new_tokens

                raw_blocks: List[Dict[str, Any]] = []
                for res in pipeline.predict(image_path, **predict_kwargs):
                    # Extract parsing_res_list directly from PaddleX result dict/json
                    res_dict = None
                    if hasattr(res, "json"):
                        j = res.json
                        res_dict = j.get("res", j) if isinstance(j, dict) else None
                    elif isinstance(res, dict):
                        res_dict = res.get("res", res)
                    if not isinstance(res_dict, dict):
                        continue
                    for b in res_dict.get("parsing_res_list") or []:
                        raw_content = str(b.get("block_content") or "")
                        label = str(b.get("block_label") or "")
                        cleaned, was_trimmed = clean_block_text(raw_content, label)
                        bbox = b.get("block_bbox")
                        raw_blocks.append(
                            {
                                "id": b.get("block_id"),
                                "order": b.get("block_order"),
                                "label": label,
                                "bbox": bbox,
                                "bbox_1000": normalize_bbox_1000(bbox, img_w, img_h),
                                "polygon": b.get("block_polygon_points"),
                                "text": cleaned,
                                "trimmed_repetition": was_trimmed,
                            }
                        )

                formatted_text, kept_blocks, trimmed_blocks = format_blocks_to_text(raw_blocks)
                elapsed_ms = int(round((time.time() - t_page) * 1000))

                if layout_output_path:
                    atomic_write_json(
                        layout_output_path,
                        {
                            "key": key,
                            "image_path": image_path,
                            "image_width": img_w,
                            "image_height": img_h,
                            "pipeline_version": "v1.8",
                            "model": args.model,
                            "extracted_at": datetime.now(timezone.utc).isoformat(),
                            "blocks_count": len(raw_blocks),
                            "trimmed_blocks": trimmed_blocks,
                            "blocks": raw_blocks,
                        },
                    )

                sys.stderr.write(
                    f"[paddleocr-vl] ({idx}/{len(pages)}) {key}: {len(formatted_text)} chars, "
                    f"{len(raw_blocks)} blocks (trimmed={trimmed_blocks}) in {elapsed_ms / 1000:.1f}s\n"
                )
                sys.stderr.flush()

                results.append(
                    {
                        "key": key,
                        "ok": bool(formatted_text),
                        "text": formatted_text,
                        "blocks_count": len(raw_blocks),
                        "kept_blocks": kept_blocks,
                        "trimmed_blocks": trimmed_blocks,
                        "image_width": img_w,
                        "image_height": img_h,
                        "layout_path": layout_output_path or None,
                        "elapsed_ms": elapsed_ms,
                        "error": None if formatted_text else "Empty OCR text after cleaning",
                    }
                )
            except Exception as exc:
                elapsed_ms = int(round((time.time() - t_page) * 1000))
                sys.stderr.write(
                    f"[paddleocr-vl] ({idx}/{len(pages)}) {key} FAILED ({elapsed_ms / 1000:.1f}s): {exc}\n"
                )
                sys.stderr.flush()
                results.append(
                    {
                        "key": key,
                        "ok": False,
                        "text": "",
                        "blocks_count": 0,
                        "kept_blocks": 0,
                        "trimmed_blocks": 0,
                        "layout_path": None,
                        "elapsed_ms": elapsed_ms,
                        "error": str(exc),
                    }
                )

        atomic_write_json(
            args.output,
            {
                "pipeline_version": "v1.8",
                "model": args.model,
                "repetition_penalty": args.repetition_penalty,
                "max_new_tokens": args.max_new_tokens,
                "results": results,
            },
        )
        return 0
    finally:
        cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
