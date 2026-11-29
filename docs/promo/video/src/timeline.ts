// 全片唯一的时间表（第二版）。配乐是 RAVE，110 BPM、4/4；切点和大动作都落在小节线或拍点上。
// 注意：这里的拍点网格是「作者听到的」网格，比曲子编曲上的小节线早一拍（0.545 秒）。
// 作者数的第一拍是低音进来的那一下，不是音量最大的那一下；配乐文件已按此对好（scripts/build-bgm.sh）。
// 听感上 8 拍（4.36 秒，约 262 帧）是一个循环；每个循环里哪些位置有鼓见 analysis/rave_pattern.json。
// 「片内小节」从 0 起；配乐取曲子的哪一段见 scripts/build-bgm.sh 和 ../storyboard.md。

export const FPS = 60;
export const WIDTH = 1920;
export const HEIGHT = 1080;

export const BPM = 110;
export const BEAT = 60 / BPM; // 一拍 0.5455 秒
export const BAR = 4 * BEAT; // 一小节 2.1818 秒 ≈ 130.9 帧

/** 片内第 n 小节的起点帧（n 可以是小数：0.25 小节 = 1 拍）。 */
export const barF = (n: number) => Math.round(n * BAR * FPS);
/** 片内第 b 拍的起点帧（b 从 0 起，可以是小数）。 */
export const beatF = (b: number) => Math.round(b * BEAT * FPS);
/** 实际帧 → 片内拍数（带小数）。 */
export const frameToBeat = (frame: number) => frame / (BEAT * FPS);

export const TOTAL = 84 * FPS; // 5040 帧；配乐在 81.3 秒结束，之后片尾静止

type Act = { from: number; to: number; bars: [number, number] };
const act = (a: number, b: number, to = barF(b)): Act => ({ from: barF(a), to, bars: [a, b] });

/** 五幕。每一幕是一个组件，内部再按小节分镜。 */
export const ACTS = {
  intro: act(0, 8), // 一 前奏：两句提问、玻璃板显形、鼓花闪切
  dropA: act(8, 16), // 二 高潮 A：主视觉、今日记录/活跃、自动记录、特别关注、搜索
  dropB: act(16, 24), // 三 高潮 B：统计、成就、海报、主题色
  calm: act(24, 29), // 四 静场一小节 + 五 间奏四小节：数据只存本机 / 四句隐私与体积
  finale: act(29, 37, TOTAL), // 六 蓄力 + 七 终章 + 片尾定版（静止到最后一帧）
} as const;

export type ActId = keyof typeof ACTS;
export const MUSIC_END = barF(37.25); // 曲终的帧（曲子比画面网格晚一拍结束）
