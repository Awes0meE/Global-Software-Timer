# RAVE：把高潮段的 10 个循环叠起来，得到一个循环（8 拍）里每个十六分位置的平均冲击强度，
# 再逐循环核对强拍是否都在。输出的是成片时间（已加 42.5 ms 输出偏移）。
import json, sys
from pathlib import Path
import librosa, numpy as np
y, sr = librosa.load(sys.argv[1], sr=None, mono=True)
OFF = 0.0425; BEAT = 60 / 110; hop = 64
e = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop); e /= np.percentile(e, 99.7)
t = librosa.times_like(e, sr=sr, hop_length=hop) + OFF - 0.012
at = lambda s: float(e[(t > s - 0.035) & (t < s + 0.035)].max())
loops = [32, 40, 48, 56, 64, 72, 80, 88, 132, 140]   # 高潮各循环的起点（110 BPM 的拍号）
pos = np.arange(0, 8, 0.25)
M = np.array([[at((L + p) * BEAT) for p in pos] for L in loops])
avg = M.mean(0)
print("循环内位置(拍) : 平均强度   [各循环]")
for p, a, col in zip(pos, avg, M.T):
    tag = "强" if a > 0.62 else ("中" if a > 0.38 else "")
    print(f"  {p:5.2f}  {a:4.2f} {'#'*int(a*24):24s} {tag:2s} " + " ".join(f"{v:.1f}" for v in col))
strong = [float(p) for p, a in zip(pos, avg) if a > 0.62]; mid = [float(p) for p, a in zip(pos, avg) if 0.38 < a <= 0.62]
print("强拍位置:", strong); print("中等:", mid)
print("强拍换成循环内帧号(60fps):", [round(p * BEAT * 60, 1) for p in strong])
Path(__file__).with_name("rave_pattern.json").write_text(json.dumps({"loop_beats": 8, "loop_seconds": 8 * BEAT, "loop_frames": 8 * BEAT * 60, "strong": strong, "mid": mid, "avg": [round(float(a), 3) for a in avg]}, indent=1) + "\n")
# 蓄力段和间奏单独列（不是循环型）
for name, a, b in [("前奏鼓花 第28–32拍", 28, 32), ("间奏 第100–116拍", 100, 116), ("蓄力 第116–132拍", 116, 132)]:
    hits = [(p, at(p * BEAT)) for p in np.arange(a, b, 0.25)]
    print(name, " ".join(f"{p - a:g}{'!' if s > 0.62 else ''}" for p, s in hits if s > 0.38))
