#!/usr/bin/env python3
"""Generate crisp, clean documentary SFX WAV files (48kHz stereo, zero harsh synth)."""
import array
import math
import os
import random
import wave

SR = 48000
OUT_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "public", "assets", "1926-12-14", "audio")
)
os.makedirs(OUT_DIR, exist_ok=True)


def write_wav(name, left, right):
    path = os.path.join(OUT_DIR, name)
    peak = max(max(abs(x) for x in left), max(abs(x) for x in right), 1e-6)
    scale = min(1.0, 0.88 / peak)
    interleaved = array.array("h")
    for l, r in zip(left, right):
        interleaved.append(int(max(-32767, min(32767, round(l * scale * 32767)))))
        interleaved.append(int(max(-32767, min(32767, round(r * scale * 32767)))))
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(interleaved.tobytes())
    print(f"[sfx] wrote {path} ({len(left)/SR:.2f}s)")


def make_drum():
    dur = 1.1
    n = int(dur * SR)
    rng = random.Random(42)
    l, r = [0.0] * n, [0.0] * n
    lp = 0.0
    for i in range(n):
        t = i / SR
        pitch = 62.0 * (1.0 + 0.45 * math.exp(-t * 28.0))
        env = math.sin(min(1.0, t / 0.006) * math.pi / 2.0) * math.exp(-t * 4.5)
        body = (
            0.78 * math.sin(2 * math.pi * pitch * t)
            + 0.22 * math.sin(2 * math.pi * pitch * 1.48 * t)
        )
        lp = 0.72 * lp + 0.28 * rng.uniform(-1, 1)
        attack = lp * math.exp(-t * 45.0) * 0.45
        s = body * env + attack
        l[i], r[i] = s * 0.98, s * 1.0
    write_wav("sfx_drum.wav", l, r)


def make_paper():
    dur = 0.65
    n = int(dur * SR)
    rng = random.Random(108)
    l, r = [0.0] * n, [0.0] * n
    lp1 = lp2 = 0.0
    for i in range(n):
        t = i / SR
        env = (math.sin(math.pi * (t / dur)) ** 1.3) * (1.0 + 0.35 * math.sin(2 * math.pi * 6.5 * t))
        noise = rng.uniform(-1, 1)
        lp1 = 0.65 * lp1 + 0.35 * noise
        lp2 = 0.90 * lp2 + 0.10 * lp1
        hp = lp1 - lp2
        s = hp * env * 0.85
        pan = 0.15 * math.sin(math.pi * t / dur)
        l[i] = s * (1.0 - pan)
        r[i] = s * (1.0 + pan)
    write_wav("sfx_paper.wav", l, r)


def make_pen():
    dur = 0.52
    n = int(dur * SR)
    rng = random.Random(204)
    l, r = [0.0] * n, [0.0] * n
    bp = prev = 0.0
    for i in range(n):
        t = i / SR
        env = math.sin(min(1.0, t / 0.04) * math.pi / 2.0) * math.exp(-max(0.0, t - 0.32) * 14.0)
        raw = rng.uniform(-1, 1)
        bp = 0.55 * bp + 0.45 * (raw - prev)
        prev = raw
        grain = 0.7 + 0.3 * math.sin(2 * math.pi * 24.0 * t)
        s = bp * env * grain * 0.65
        l[i], r[i] = s * 0.9, s * 1.05
    write_wav("sfx_pen.wav", l, r)


def make_press():
    dur = 1.25
    n = int(dur * SR)
    rng = random.Random(309)
    l, r = [0.0] * n, [0.0] * n
    clicks = [0.08, 0.34, 0.60, 0.86]
    for c_t in clicks:
        idx0 = int(c_t * SR)
        for j in range(int(0.18 * SR)):
            pos = idx0 + j
            if pos >= n:
                break
            t = j / SR
            clack = (
                0.55 * math.sin(2 * math.pi * 165.0 * t) * math.exp(-t * 28.0)
                + 0.35 * math.sin(2 * math.pi * 820.0 * t) * math.exp(-t * 95.0)
                + 0.25 * rng.uniform(-1, 1) * math.exp(-t * 60.0)
            )
            l[pos] += clack * 0.85
            r[pos] += clack * 0.95
    write_wav("sfx_press.wav", l, r)


def make_morse():
    dur = 1.6
    n = int(dur * SR)
    l, r = [0.0] * n, [0.0] * n
    pattern = "...-.-..-."
    dit, dah, gap = 0.048, 0.115, 0.042
    cur = 0.05
    for sym in pattern:
        d = dah if sym == "-" else dit
        m = int(d * SR)
        edge = int(0.005 * SR)
        i0 = int(cur * SR)
        for j in range(m):
            pos = i0 + j
            if pos >= n:
                break
            t = j / SR
            env = 1.0
            if j < edge:
                env = j / max(1, edge)
            elif j > m - edge:
                env = max(0.0, (m - j) / max(1, edge))
            s = math.sin(2 * math.pi * 740.0 * t) * env * 0.55
            l[pos] += s * 0.8
            r[pos] += s * 1.0
        cur += d + gap
    write_wav("sfx_morse.wav", l, r)


def make_whoosh():
    dur = 0.72
    n = int(dur * SR)
    rng = random.Random(512)
    l, r = [0.0] * n, [0.0] * n
    lp = 0.0
    for i in range(n):
        t = i / SR
        p = t / dur
        env = math.sin(math.pi * p) ** 1.6
        cutoff = 0.04 + 0.22 * math.sin(math.pi * p)
        lp = (1.0 - cutoff) * lp + cutoff * rng.uniform(-1, 1)
        sub = 0.28 * math.sin(2 * math.pi * (48.0 + 35.0 * (1.0 - p)) * t) * env
        s = lp * env * 0.95 + sub
        l[i] = s * (1.0 - 0.2 * (p - 0.5))
        r[i] = s * (1.0 + 0.2 * (p - 0.5))
    write_wav("sfx_whoosh.wav", l, r)


if __name__ == "__main__":
    make_drum()
    make_paper()
    make_pen()
    make_press()
    make_morse()
    make_whoosh()
