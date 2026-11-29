# 第二首配乐（作者提供的 RAVE）的节拍和段落分析。
# 用法：uv run --with librosa --with scipy --python 3.11 python -I analysis/rave.py <mp3>
import json, sys
from pathlib import Path
import librosa, numpy as np
from scipy.signal import butter, sosfilt

src = Path(sys.argv[1]); out = Path(__file__).resolve().parent
y, sr = librosa.load(src, sr=None, mono=True); dur = len(y) / sr
_, yp = librosa.effects.hpss(y)
tempo, beats = librosa.beat.beat_track(y=yp, sr=sr, tightness=400, units="time")
i = np.arange(len(beats)); A = np.vstack([i, np.ones_like(i)]).T
(T, t0), *_ = np.linalg.lstsq(A, beats, rcond=None); res = beats - (t0 + i * T)
print(f"dur={dur:.2f}s tempo={float(np.atleast_1d(tempo)[0]):.2f} fitBPM={60/T:.3f} t0={t0:.4f} T={T:.5f} 残差 max={np.abs(res).max()*1000:.0f}ms mean={np.abs(res).mean()*1000:.1f}ms n={len(beats)}")

hop = 256
def env_of(lo, hi):
    sos = butter(4, [lo, hi], btype="band", fs=sr, output="sos")
    return librosa.onset.onset_strength(y=sosfilt(sos, y), sr=sr, hop_length=hop)
kick, snare, hat = env_of(35, 150), env_of(1000, 3500), env_of(6000, 14000)
et = librosa.times_like(kick, sr=sr, hop_length=hop)
full = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)

def fold(e, period, n=4):
    r = []
    for k in range(int(period / 0.004)):
        ph = k * 0.004; g = np.arange(ph, dur, period); r.append((float(np.interp(g, et, e).mean()), ph))
    r.sort(reverse=True); pick = []
    for s, ph in r:
        if all(min(abs(ph - q), period - abs(ph - q)) > 0.04 for _, q in pick): pick.append((round(s, 2), round(ph, 3)))
        if len(pick) == n: break
    return pick
for name, per in [("半拍", T / 2), ("拍", T), ("2 拍", 2 * T), ("小节(4拍)", 4 * T), ("4 小节", 16 * T), ("8 小节", 32 * T)]:
    print(name, f"{per:.4f}s", "kick", fold(kick, per, 3), "full", fold(full, per, 3))

rms = librosa.feature.rms(y=y, frame_length=4096, hop_length=1024)[0]; rt = librosa.times_like(rms, sr=sr, hop_length=1024)
sos = butter(4, 120, btype="low", fs=sr, output="sos"); lowrms = librosa.feature.rms(y=sosfilt(sos, y), frame_length=4096, hop_length=1024)[0]
bar = 4 * T; ph = fold(kick, bar, 1)[0][1]
print(f"小节相位(kick)={ph}  小节长={bar:.4f}s")
peak, lpeak = rms.max(), lowrms.max(); rows = []
b = 0; a = ph - bar * np.ceil(ph / bar)
while a < dur:
    m = (rt >= a) & (rt < a + bar)
    if m.any():
        k = float(np.interp(np.arange(max(a, 0), min(a + bar, dur), T), et, kick).mean())
        h = float(np.interp(np.arange(max(a, 0), min(a + bar, dur), T / 2), et, hat).mean())
        rows.append((b, a, rms[m].mean() / peak, lowrms[m].mean() / lpeak, k, h))
    a += bar; b += 1
print("小节 | 起点 | 全频RMS | 低频RMS | kick | hat")
for b, a, r, l, k, h in rows:
    print(f"{b:3d} {a:7.2f} {r:5.2f} {'#'*int(24*r):24s} {l:5.2f} {'='*int(12*l):12s} {k:5.2f} {h:5.2f}")
(out / "rave_beat_data.json").write_text(json.dumps({"source": src.name, "duration": dur, "bpm": 60 / T, "t0": float(t0), "T": float(T), "bar_phase": ph,
  "beats": [float(x) for x in beats], "residual_max_ms": float(np.abs(res).max() * 1000),
  "bars": [{"bar": b, "t": float(a), "rms": float(r), "low": float(l), "kick": k, "hat": h} for b, a, r, l, k, h in rows]}, indent=1) + "\n")
