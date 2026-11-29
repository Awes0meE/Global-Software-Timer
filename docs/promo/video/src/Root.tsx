import { Composition } from "remotion";
import { ACT_LIST, Main } from "./Main";
import { useFonts } from "./lib/fonts";
import { ACTS, FPS, HEIGHT, TOTAL, WIDTH } from "./timeline";

/** 单幕预览：只有这一幕，没有声音。出静帧自检时用。 */
const Solo = (Act: React.FC): React.FC => {
  const Wrapped: React.FC = () => {
    useFonts();
    return <Act />;
  };
  return Wrapped;
};

export const Root: React.FC = () => (
  <>
    <Composition id="GstPromo" component={Main} defaultProps={{ bgm: true }} durationInFrames={TOTAL} fps={FPS} width={WIDTH} height={HEIGHT} />
    {ACT_LIST.map(({ id, component }) => (
      <Composition key={id} id={`act-${id}`} component={Solo(component)} durationInFrames={ACTS[id].to - ACTS[id].from} fps={FPS} width={WIDTH} height={HEIGHT} />
    ))}
  </>
);
