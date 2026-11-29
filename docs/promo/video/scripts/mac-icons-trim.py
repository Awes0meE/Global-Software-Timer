import sys, pathlib
from PIL import Image
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
sheet = Image.new("RGB", (5 * 300, 2 * 300), (38, 38, 44))
for i, p in enumerate(sorted(src.glob("*.png"))):
    im = Image.open(p).convert("RGBA")
    # 按不透明度裁掉 macOS 图标四周的透明留白和软阴影（alpha > 200 才算图标本体）
    box = im.split()[3].point(lambda a: 255 if a > 200 else 0).getbbox()
    side = max(box[2] - box[0], box[3] - box[1])
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    crop = im.crop((round(cx - side / 2), round(cy - side / 2), round(cx + side / 2), round(cy + side / 2))).resize((256, 256), Image.LANCZOS)
    crop.save(dst / p.name)
    sheet.paste(crop, ((i % 5) * 300 + 22, (i // 5) * 300 + 22), crop)
    print(p.name, box)
sheet.save(sys.argv[3], quality=92)
