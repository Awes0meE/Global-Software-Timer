// 三 高潮 B（片内 16–24 小节，幕内 1047 帧）。配乐这一段的律动是 8 拍一个循环（261.8 帧），正好四个循环，
// 一段一个，切点都在循环起点（幕内 0 / 262 / 524 / 785）：
//   循环 1  统计页：「比上期」特写 → 第 4 拍到位在「开着没用」      A3Stats
//   循环 2  成就页：热力图一格格亮 → 里程碑六块对后半循环的六个强拍  A3Achievements
//   循环 3  海报：转台一个循环转一整圈，主角起点冲出、第 6 拍回到正面  A3Posters
//   循环 4  主题色：一拍换一张，第 7 拍换成浅色                      A3Themes
// 鼓点的换算在 A3Kit 的 loopStart / hit。
import { AbsoluteFill, Sequence } from "remotion";
import { ACTS } from "../timeline";
import { A3Achievements, ACH_FROM } from "./A3Achievements";
import { A3Posters, POSTER_FROM } from "./A3Posters";
import { A3Stats } from "./A3Stats";
import { A3Themes, THEME_FROM } from "./A3Themes";

const END = ACTS.dropB.to - ACTS.dropB.from;

export const A3DropB: React.FC = () => (
  <AbsoluteFill style={{ background: "#09090c" }}>
    <Sequence name="统计" from={0} durationInFrames={ACH_FROM}>
      <A3Stats />
    </Sequence>
    <Sequence name="成就" from={ACH_FROM} durationInFrames={POSTER_FROM - ACH_FROM}>
      <A3Achievements />
    </Sequence>
    <Sequence name="海报" from={POSTER_FROM} durationInFrames={THEME_FROM - POSTER_FROM}>
      <A3Posters />
    </Sequence>
    <Sequence name="主题色" from={THEME_FROM} durationInFrames={END - THEME_FROM}>
      <A3Themes />
    </Sequence>
  </AbsoluteFill>
);
