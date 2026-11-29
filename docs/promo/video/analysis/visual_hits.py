# 画面重音核对：从成片里量每一帧的画面变化量，找出突变的帧，和实测鼓点（rave_hits.json）逐个比。
# 用法：uv run --with numpy --python 3.11 python -I analysis/visual_hits.py out/gst-promo.mp4 [起帧 止帧]
import json, re, subprocess, sys
from pathlib import Path
import numpy as np
mp4 = sys.argv[1]; a = int(sys.argv[2]) if len(sys.argv) > 2 else 0; b = int(sys.argv[3]) if len(sys.argv) > 3 else 10**9
here = Path(__file__).resolve().parent
detected = {h["frame"] for h in json.loads((here / "rave_hits.json").read_text()) if h["strength"] >= 0.6}
# 高潮段每个循环的型是固定的（rave_pattern.json），个别循环里某一下偏弱没过检测阈值，这里按型补齐
pat = json.loads((here / "rave_pattern.json").read_text()); BEAT_F = 60 / 110 * 60
grid = {(L + q) * BEAT_F for L in (32, 40, 48, 56, 64, 72, 80, 88, 132, 140) for q in pat["strong"] + pat["mid"]}
hits = sorted(detected | grid)
out = subprocess.run(["ffmpeg", "-hide_banner", "-i", mp4, "-vf", "scale=320:-1,select='gte(scene,0)',metadata=print", "-an", "-f", "null", "-"], capture_output=True, text=True).stderr
sc = np.array([float(x) for x in re.findall(r"scene_score=([0-9.]+)", out)])
n = len(sc); base = np.array([np.median(sc[max(0, i - 20):i + 20]) for i in range(n)])
peaks = [i for i in range(2, n - 2) if a <= i <= b and sc[i] > 0.02 and sc[i] > 3.5 * base[i] + 0.008 and sc[i] == sc[max(0, i - 3):i + 4].max()]
print(f"{n} 帧；画面突变 {len(peaks)} 处（帧号 = 变化后的第一帧）")
off = []
for p in peaks:
    h = min(hits, key=lambda x: abs(x - p)); d = round(p - h, 1); off.append(d)
    print(f"  帧 {p:5d} ({p/60:6.2f}s) 变化量 {sc[p]:.3f}  最近鼓点 帧 {h:7.1f}  差 {d:+.1f}{'' if abs(d) <= 1.5 else '   ←'}")
off = np.array(off); print(f"在 ±1.5 帧（25 毫秒）内：{int((np.abs(off) <= 1.5).sum())}/{len(off)}；偏差 >2 帧：{int((np.abs(off) > 2).sum())}")
