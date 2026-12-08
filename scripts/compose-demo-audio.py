import array
import math
import os
import random
import wave

SR = 48000
OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'tmp', 'demo-video'))


def add_stereo(left, right, mono_buf, start_s, gain=1.0, pan=0.0):
    start_idx = int(round(start_s * SR))
    angle = (pan + 1.0) * math.pi / 4.0
    gl = gain * math.cos(angle)
    gr = gain * math.sin(angle)
    n_total = len(left)
    for i, s in enumerate(mono_buf):
        pos = start_idx + i
        if 0 <= pos < n_total:
            left[pos] += s * gl
            right[pos] += s * gr


def add_timpani_hit(left, right, t_s, freq=73.42, gain=0.45, pan=-0.05):
    """Crisp, short-decay muffled war drum thump (zero lingering hum)."""
    dur = 0.55
    n = int(dur * SR)
    rng = random.Random(int(t_s * 100) + 17)
    buf = [0.0] * n
    lp = 0.0
    for i in range(n):
        t = i / SR
        pitch = freq * (1.0 + 0.38 * math.exp(-t * 32.0))
        env = math.sin(min(1.0, t / 0.005) * math.pi / 2.0) * math.exp(-t * 6.5)
        body = 0.82 * math.sin(2.0 * math.pi * pitch * t) + 0.18 * math.sin(2.0 * math.pi * pitch * 1.5 * t)
        raw = rng.uniform(-1.0, 1.0)
        lp = 0.70 * lp + 0.30 * raw
        mallet = lp * math.exp(-t * 42.0) * 0.55
        buf[i] = body * env + mallet
    add_stereo(left, right, buf, t_s, gain=gain, pan=pan)


def add_soft_click(left, right, t_s, gain=0.20, pan=0.14):
    """Subtle 35ms wooden/brass UI timeline click."""
    dur = 0.035
    n = int(dur * SR)
    buf = [0.0] * n
    for i in range(n):
        t = i / SR
        env = math.exp(-t * 140.0)
        buf[i] = (0.65 * math.sin(2.0 * math.pi * 920.0 * t) + 0.35 * math.sin(2.0 * math.pi * 1840.0 * t)) * env
    add_stereo(left, right, buf, t_s, gain=gain, pan=pan)


def add_morse_burst(left, right, t_s, pattern='...-', gain=0.18, pan=-0.18):
    """Crisp 1926 wartime Morse telegraph signal burst (760 Hz filtered key)."""
    dit = 0.042
    dah = 0.105
    gap = 0.038
    freq = 760.0
    cur_t = t_s
    for sym in pattern:
        d = dah if sym == '-' else dit
        n = int(d * SR)
        buf = [0.0] * n
        edge = int(0.005 * SR)
        for i in range(n):
            t = i / SR
            env = 1.0
            if i < edge:
                env = i / max(1, edge)
            elif i > n - edge:
                env = max(0.0, (n - i) / max(1, edge))
            buf[i] = math.sin(2.0 * math.pi * freq * t) * env
        add_stereo(left, right, buf, cur_t, gain=gain, pan=pan)
        cur_t += d + gap


def add_paper_rustle(left, right, t_s, dur_s=0.60, gain=0.22, pan=-0.10):
    rng = random.Random(101 + int(t_s * 10))
    n = int(dur_s * SR)
    buf = [0.0] * n
    lp1 = 0.0
    lp2 = 0.0
    for i in range(n):
        t = i / SR
        env = math.sin(math.pi * (t / dur_s)) ** 1.4
        noise = rng.uniform(-1.0, 1.0)
        lp1 = 0.80 * lp1 + 0.20 * noise
        lp2 = 0.94 * lp2 + 0.06 * lp1
        buf[i] = (lp1 - lp2) * env * 2.0
    add_stereo(left, right, buf, t_s, gain=gain, pan=pan)


def add_zoom_whoosh(left, right, t_s, dur_s=1.35, gain=0.24):
    rng = random.Random(777)
    n = int(dur_s * SR)
    lp_l = 0.0
    lp_r = 0.0
    start_idx = int(round(t_s * SR))
    for i in range(n):
        frac = i / max(1, n - 1)
        env = math.sin(math.pi * frac) ** 1.45
        alpha = 0.03 + 0.18 * math.sin(math.pi * frac)
        n1 = rng.uniform(-1.0, 1.0)
        n2 = rng.uniform(-1.0, 1.0)
        lp_l = (1.0 - alpha) * lp_l + alpha * n1
        lp_r = (1.0 - alpha) * lp_r + alpha * n2
        pos = start_idx + i
        if 0 <= pos < len(left):
            left[pos] += lp_l * env * gain
            right[pos] += lp_r * env * gain


def add_reverb_tail(left, right, wet=0.16):
    delays_l = [int(0.029 * SR), int(0.057 * SR)]
    delays_r = [int(0.035 * SR), int(0.067 * SR)]
    gains = [0.38, 0.22]
    n = len(left)
    out_l = list(left)
    out_r = list(right)
    for d, g in zip(delays_l, gains):
        for i in range(d, n):
            out_l[i] += right[i - d] * g * wet
    for d, g in zip(delays_r, gains):
        for i in range(d, n):
            out_r[i] += left[i - d] * g * wet
    return out_l, out_r


def build_sfx_track(duration_s, map_offset_s, out_wav_path):
    n_samples = int(round(duration_s * SR))
    left = [0.0] * n_samples
    right = [0.0] * n_samples

    # 1. Parchment paper turn at Flow intro -> 1926 map crossfade
    if map_offset_s > 0.5:
        add_paper_rustle(left, right, map_offset_s - 0.10, dur_s=0.60, gain=0.22, pan=-0.10)
        add_morse_burst(left, right, 0.50, pattern='..-.', gain=0.15, pan=-0.20)

    # 2. Wartime Morse dispatches on major military events
    add_morse_burst(left, right, map_offset_s + 1.20, pattern='.-.', gain=0.18, pan=0.20)
    add_morse_burst(left, right, map_offset_s + 4.40, pattern='..-', gain=0.16, pan=-0.16)
    add_morse_burst(left, right, map_offset_s + 6.90, pattern='...-', gain=0.18, pan=0.16)

    # 3. Crisp timeline step clicks
    for rel_t in [3.60, 5.20, 6.00, 8.10]:
        add_soft_click(left, right, map_offset_s + rel_t, gain=0.22, pan=0.12)

    # 4. Smooth air whoosh on 2.55x detail zoom
    add_zoom_whoosh(left, right, map_offset_s + 9.20, dur_s=1.35, gain=0.24)

    # 5. Three clean, short-decay drum thumps (no sustained drone)
    add_timpani_hit(left, right, map_offset_s + 0.02, freq=73.42, gain=0.44)
    add_timpani_hit(left, right, map_offset_s + 8.10, freq=73.42, gain=0.48)
    add_timpani_hit(left, right, map_offset_s + 11.20, freq=87.31, gain=0.44)

    # 6. Light spatial polish & peak-safe normalization
    left, right = add_reverb_tail(left, right, wet=0.16)

    peak = max(1e-6, max(max(abs(x) for x in left), max(abs(x) for x in right)))
    target_peak = 0.78
    norm = min(1.8, target_peak / peak)

    pcm = array.array('h')
    for i in range(n_samples):
        sl = max(-32767, min(32767, int(round(left[i] * norm * 32767))))
        sr = max(-32767, min(32767, int(round(right[i] * norm * 32767))))
        pcm.append(sl)
        pcm.append(sr)

    with wave.open(out_wav_path, 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())

    print(f'Wrote {out_wav_path} ({duration_s:.2f}s, norm={norm:.2f})')


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    build_sfx_track(17.0, map_offset_s=2.0, out_wav_path=os.path.join(OUT_DIR, 'bgm_sfx_17s.wav'))
    build_sfx_track(15.0, map_offset_s=0.0, out_wav_path=os.path.join(OUT_DIR, 'bgm_sfx_15s.wav'))


if __name__ == '__main__':
    main()
