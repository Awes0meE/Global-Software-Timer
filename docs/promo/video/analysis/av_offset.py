# 实测输出音轨相对画面的偏移（sound-design §4.6）：拿几条尖锐音效的原文件和渲出音轨做归一化互相关。
# 用法：uv run --with numpy --with scipy --python 3.11 python -I analysis/av_offset.py <渲出音轨.wav(48k mono)> <探针...>
#   探针写成  文件路径:设计起点帧(60fps)
import sys, subprocess, io
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

sr, y = wavfile.read(sys.argv[1]); y = y.astype(np.float64) / 32768
hp = butter(4, 1500, btype="high", fs=sr, output="sos")   # 高通，压掉配乐，留下瞬态
yh = sosfilt(hp, y)
for probe in sys.argv[2:]:
    path, frame = probe.rsplit(":", 1); frame = float(frame)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(sr), "-f", "wav", "-"], capture_output=True).stdout
    _, x = wavfile.read(io.BytesIO(raw)); x = sosfilt(hp, x.astype(np.float64) / 32768)
    x = x[: int(0.25 * sr)]
    start = int(frame / 60 * sr); lo = max(0, start - int(0.15 * sr)); seg = yh[lo: start + int(0.15 * sr) + len(x)]
    c = np.correlate(seg, x, mode="valid")
    n = np.sqrt(np.convolve(seg ** 2, np.ones(len(x)), mode="valid") * (x ** 2).sum()) + 1e-12
    k = int(np.argmax(c / n)); lag = (lo + k - start) / sr
    print(f"{path.split('/')[-1]:22s} 设计起点 f{frame:.0f}  实测滞后 {lag*1000:+7.2f} ms = {lag*60:+.2f} 帧  相关 {float((c/n)[k]):.2f}")
