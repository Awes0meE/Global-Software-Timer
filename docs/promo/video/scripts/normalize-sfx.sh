#!/usr/bin/env bash
# 把录得轻的几条音效提到峰值约 -3 dBFS（只加增益，不压缩），写成 public/audio/sfx/n-fs-<id>.wav。
# 原文件不动；增益值记在 ASSETS.md。用法：bash scripts/normalize-sfx.sh
set -euo pipefail
cd "$(dirname "$0")/../public/audio/sfx"
# id:增益(dB)  —— 增益 = -3 − 原峰值（audio-manifest.json 的 sample_peak_dbfs）
for item in 766640:16.2 570754:7.5 470189:21.4 540142:23.3 614170:17.0; do
  id="${item%%:*}"; gain="${item##*:}"
  ffmpeg -v error -y -i "fs-$id.mp3" -af "volume=${gain}dB" -ar 48000 "n-fs-$id.wav"
  echo "n-fs-$id.wav +${gain}dB"
done
