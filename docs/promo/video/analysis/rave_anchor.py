# RAVE：定准小节线锚点（高潮第一拍），并核对两处接点前后是否对得上。
import sys, numpy as np, librosa
from scipy.signal import butter, sosfilt
y, sr = librosa.load(sys.argv[1], sr=None, mono=True)
T = 0.545410; BAR = 4 * T
hop = 64
sos = butter(4, [35, 180], btype="band", fs=sr, output="sos")
low = librosa.onset.onset_strength(y=sosfilt(sos, y), sr=sr, hop_length=hop); full = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
t = librosa.times_like(low, sr=sr, hop_length=hop)
def peak(e, c, w=0.12):
    m = (t > c - w) & (t < c + w); return float(t[m][np.argmax(e[m])])
for name, c in [("drop1 第一拍", 22.388), ("drop1 第二段", 39.84), ("间奏起点", 59.48), ("build 起点", 76.93), ("drop2 第一拍", 85.66), ("drop2 第二段", 103.11), ("末小节", 118.38)]:
    print(f"{name}: 估计 {c:.3f}  低频峰 {peak(low,c):.3f}  全频峰 {peak(full,c):.3f}")
# 高潮段里每个拍点的低频 onset 峰相对网格的偏差
anchor = peak(low, 22.388)
dev = []
for k in range(0, 60):
    c = anchor + k * T
    if 22 < c < 55: dev.append(peak(low, c, 0.08) - c)
dev = np.array(dev); print(f"锚点 {anchor:.4f}  拍点偏差 mean {dev.mean()*1000:+.1f}ms  std {dev.std()*1000:.1f}ms  max {np.abs(dev).max()*1000:.0f}ms")
# 用整段拍点重新拟合拍长
ks = np.array([k for k in range(0, 180) if (22 < anchor + k*T < 55) or (86 < anchor + k*T < 118)])
ps = np.array([peak(low, anchor + k*T, 0.08) for k in ks]); A = np.vstack([ks, np.ones_like(ks)]).T
(T2, a2), *_ = np.linalg.lstsq(A, ps, rcond=None); print(f"重拟合 T={T2:.6f} BPM={60/T2:.4f} 锚点={a2:.4f} 残差 std {np.std(ps-(a2+ks*T2))*1000:.1f}ms")
C = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=512); C /= (np.linalg.norm(C, axis=0, keepdims=True) + 1e-9); f = lambda s: int(round(s * sr / 512))
def sim(a, b, n=4):  # a 之后 n 小节 与 b 之后 n 小节
    L = f(n * BAR); return float((C[:, f(a):f(a)+L] * C[:, f(b):f(b)+L]).sum(0).mean())
print("接点 1：间奏第 5 小节(68.20) ↔ build 起点(76.93) 之后 4 小节相似度", round(sim(68.20, 76.93), 3), "；对照 间奏内相邻 4 小节", round(sim(59.48, 68.20), 3))
print("接点 2：drop2 起点(85.66) ↔ drop2 第 13 小节(111.84) 之后 4 小节相似度", round(sim(85.66, 111.84), 3), "；对照 85.66↔103.11", round(sim(85.66, 103.11), 3))
