import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";
import { A1Intro } from "./acts/A1Intro";
import { A2DropA } from "./acts/A2DropA";
import { A3DropB } from "./acts/A3DropB";
import { A4Calm } from "./acts/A4Calm";
import { A5Finale } from "./acts/A5Finale";
import { useFonts } from "./lib/fonts";
import { SFX } from "./sfx";
import { ACTS, TOTAL, type ActId } from "./timeline";

export const BGM_SRC = "audio/bgm/bgm-edit.wav";
export const BGM_VOLUME = 0.55;

export const ACT_LIST: { id: ActId; label: string; component: React.FC }[] = [
  { id: "intro", label: "一 前奏", component: A1Intro },
  { id: "dropA", label: "二 高潮 A", component: A2DropA },
  { id: "dropB", label: "三 高潮 B", component: A3DropB },
  { id: "calm", label: "四五 静场与间奏", component: A4Calm },
  { id: "finale", label: "六七 蓄力与终章", component: A5Finale },
];

export type MainProps = { bgm?: boolean };

export const Main: React.FC<MainProps> = ({ bgm = true }) => {
  useFonts();
  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      {ACT_LIST.map(({ id, component: Act }) => (
        <Sequence key={id} name={id} from={ACTS[id].from} durationInFrames={ACTS[id].to - ACTS[id].from}>
          <Act />
        </Sequence>
      ))}
      {SFX.map((s, i) => (
        <Sequence key={i} name={`音效 ${s.note}`} from={s.from} durationInFrames={s.durationInFrames}>
          <Audio src={staticFile(s.src)} volume={s.volume} />
        </Sequence>
      ))}
      {bgm ? (
        <Sequence name="配乐" from={0} durationInFrames={TOTAL}>
          <Audio src={staticFile(BGM_SRC)} volume={BGM_VOLUME} />
        </Sequence>
      ) : null}
    </AbsoluteFill>
  );
};
