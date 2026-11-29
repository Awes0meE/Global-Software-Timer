#!/usr/bin/env bash
# 把配乐剪成 84 秒的成片版（public/audio/bgm/bgm-edit.wav，不进仓库）。
# 曲子：RAVE — KKK / GANGSTER / HSHK。文件由作者提供，放在 public/audio/bgm/rave_user-provided.mp3；
# 这是商业发行的曲子，许可证没有核实，见 ASSETS.md。
#
# 110 BPM，一拍 0.545455 s，小节长 2.181818 s。编曲全进的那一下在源曲 22.372 s（analysis/rave_anchor.py），
# 但作者听到的第一拍是它前一拍（源曲 21.827 s，低音进来的那一下）。所以画面的拍点网格比曲子早一拍：
# 画面的高潮第一拍（片内第 8 小节线，17.4545 s）对源曲 21.827 s，即 片内时间 = 源曲时间 − 4.372。
# 片内 → 源曲：
#   0 – 63.818 s  ← 4.372 – 68.190    （前奏 + 高潮 16 小节 + 静音 1 小节 + 间奏 4 小节）
#   63.818 – 72.545 s ← 76.917 – 85.645 （蓄力 4 小节，接点 1）
#   72.545 – 81.3 s   ← 111.826 – 120.6 （第二段高潮最后 4 小节 + 尾音，接点 2）
# 输出音轨偏移：成片的音轨比画面晚 42.5 ms（实测，见 src/sfx.ts 末尾），所以开头多裁 42.5 ms。
# 接点处各提前 30 ms 切、交叉淡化 30 ms，不切在鼓头上。
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=public/audio/bgm
SRC="$DIR/rave_user-provided.mp3"
[ -f "$SRC" ] || { echo "缺少 $SRC（作者提供的 RAVE）"; exit 1; }
ffmpeg -v error -y -i "$SRC" -filter_complex \
  "[0:a]atrim=4.4145:68.190,asetpts=PTS-STARTPTS[a];[0:a]atrim=76.887:85.645,asetpts=PTS-STARTPTS[b];[0:a]atrim=111.796:121.2,asetpts=PTS-STARTPTS[c];[a][b]acrossfade=d=0.03:c1=qsin:c2=qsin[ab];[ab][c]acrossfade=d=0.03:c1=qsin:c2=qsin,afade=t=in:d=0.05,apad=whole_dur=84[o]" \
  -map "[o]" -ar 48000 "$DIR/bgm-edit.wav"
echo "wrote $DIR/bgm-edit.wav"
