# RAVE：量出成片时间轴上每个循环（8 拍 = 4.364 s，听感上的一个四四拍小节）里真实的鼓点。
# 输入是剪好的 bgm-edit.wav（它在成片里整体晚 42.5 ms，这里加回去，输出的都是成片时间）。
# 用法：uv run --with librosa --with scipy --python 3.11 python -I analysis/rave_hits.py public/audio/bgm/bgm-edit.wav
import json, sys
from pathlib import Path
import librosa, numpy as np
from scipy.signal import butter, sosfilt, find_peaks

y, sr = librosa.load(sys.argv[1], sr=None, mono=True)
OFF = 0.0425; BEAT = 60 / 110; hop = 64
def env(lo, hi):
    sos = butter(4, [lo, hi], btype="band", fs=sr, output="sos")
    return librosa.onset.onset_strength(y=sosfilt(sos, y), sr=sr, hop_length=hop)
bands = {"kick": env(30, 110), "snare": env(180, 400) + env(1500, 5000), "hat": env(7000, 14000)}
t = librosa.times_like(bands["kick"], sr=sr, hop_length=hop) + OFF - 0.012  # onset_strength 的峰比真实起音晚约 12 ms
hits = []
for name, e in bands.items():
    e = e / np.percentile(e, 99.5)
    pk, pr = find_peaks(e, height=0.3, distance=int(0.09 * sr / hop))
    hits += [(float(t[i]), name, float(min(1.5, e[i]))) for i in pk]
hits.sort()
out = []
def show(label, b0, b1, bands_wanted=("kick", "snare")):
    print(f"\n== {label}（成片 {b0*BEAT:.2f}–{b1*BEAT:.2f} s，110 BPM 的第 {b0}–{b1} 拍）")
    for loop_start in range(b0, b1, 8):
        row = []
        for tt, name, s in hits:
            beat = tt / BEAT
            if loop_start <= beat + 0.06 < min(loop_start + 8, b1) and name in bands_wanted and s >= 0.45:
                q = round((beat - loop_start) * 4) / 4
                row.append((q, name, s, tt))
                out.append({"t": round(tt, 4), "frame": round(tt * 60, 1), "beat": round(beat, 3), "kind": name, "strength": round(s, 2)})
        print(f"  循环起点 {loop_start*BEAT:6.2f}s 帧{loop_start*BEAT*60:7.1f}: " + "  ".join(f"{q:g}{'K' if n=='kick' else 'S'}{'!' if s>0.9 else ''}" for q, n, s, _ in row))
show("前奏鼓花", 28, 32); show("高潮 A", 32, 64); show("高潮 B", 64, 96); show("静音小节", 96, 100, ("kick", "snare", "hat"))
show("间奏", 100, 116, ("kick", "snare", "hat")); show("蓄力", 116, 132); show("终章", 132, 148)
Path(__file__).with_name("rave_hits.json").write_text(json.dumps(out, indent=0) + "\n")
