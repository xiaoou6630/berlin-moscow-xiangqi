/**
 * 主题数据：阵营、棋子 → 卡面映射、初始布局。
 *
 * 素材由 tools/build-assets.py 从 art/soviet/ 与 art/germany/ 生成到 public/assets/。
 *
 * ⚠️ 卡面尺寸（CARD_WIDTH_UNITS / CARD_RATIO）**直接复用 src/geometry.js 的定义**，
 * 不在这里另写一份：棋盘四周的留白是由卡面尺寸反推出来的，
 * 两处一旦不同步，最外两行的牌就会伸出画布（曾经真的发生过：
 * geometry 改 0.65 而 theme 还是 0.86，结果手机上照样溢出）。
 */

// 卡面尺寸必须与几何共用同一来源，改一处即两处生效
export { CARD_ASPECT as CARD_RATIO, CARD_WIDTH_UNITS } from '#shared/geometry.js';

/**
 * 每种棋子对应的单位名（放大预览里显示，方便认牌）。
 * 与 README 的映射表一致。
 */
export const UNIT_NAMES = {
  soviet: {
    general: '莫斯科',
    advisor: '近卫步兵第 272 团',
    elephant: '战术撤退',
    horse: '库班哥萨克第 4 团',
    chariot: 'IS-2',
    cannon: '喀秋莎',
    pawn: '步兵第 554 团',
  },
  germany: {
    general: '阿登',
    advisor: '三号坦克 H 型',
    elephant: '步兵第百十四联队',
    horse: '第 15 侦察营',
    chariot: '虎式坦克 H 型',
    cannon: '利奥波德',
    pawn: '第 18 步兵团',
  },
};

/** 棋子类型的中文称谓（用于预览副标题） */
export const PIECE_LABELS = {
  general: '帅 / 将',
  advisor: '士',
  elephant: '相 / 象',
  horse: '马',
  chariot: '车',
  cannon: '炮',
  pawn: '兵 / 卒',
};

export const SOVIET = 'soviet';
export const GERMANY = 'germany';

export const FACTIONS = {
  [SOVIET]: {
    id: SOVIET,
    name: '莫斯科',
    subtitle: '苏联 · 红军',
    portrait: 'portraits/soviet.png',
    /** 棋盘上该阵营的棋子落在下方（红方） */
    side: 'red',
    accent: '#d8342a',
    cards: {
      general: 'cards/soviet/general.webp',
      advisor: 'cards/soviet/advisor.webp', // 近卫步兵第 272 团
      elephant: 'cards/soviet/elephant.webp', // 战术撤退
      horse: 'cards/soviet/horse.webp',
      chariot: 'cards/soviet/chariot.webp',
      cannon: 'cards/soviet/cannon.webp',
      pawn: 'cards/soviet/pawn.webp',
    },
  },
  [GERMANY]: {
    id: GERMANY,
    name: '柏林',
    subtitle: '德国 · 国防军',
    portrait: 'portraits/germany.png',
    side: 'black',
    accent: '#8a7b52',
    cards: {
      general: 'cards/germany/general.webp',
      advisor: 'cards/germany/advisor.webp',
      elephant: 'cards/germany/elephant.webp',
      horse: 'cards/germany/horse.webp',
      chariot: 'cards/germany/chariot.webp',
      cannon: 'cards/germany/cannon.webp',
      pawn: 'cards/germany/pawn.webp',
    },
  },
};

/** 卡面尺寸见文件顶部：从 geometry.js 复用，这里不再重复定义 */

/**
 * 棋盘四周留白：占较短边的比例。整体收一点，不要顶满屏幕。
 */
export const BOARD_INSET_RATIO = 0.05;
export const BOARD_INSET_MIN = 14;

/**
 * 背景处理。
 *
 * 亮度全部在构建阶段（tools/build-assets.py）调好，绘制时**不碰 ctx.filter**：
 * 实测 `ctx.filter = 'brightness(...)'` 在部分环境下会让这次 drawImage 的结果
 * 被合成成纯黑（底图等于没画），所以这里保持 gain=1。
 */
export const BACKDROP = {
  /** 背景按原图直出，不做任何亮度调整；只压极薄一层保证网格可读 */
  scrimAlpha: 0.08,
  scrimColor: '18, 24, 32',
  /** 棋盘内空白处至少要有的纹理方差（太扁平说明底图被压没了） */
  minTextureStd: 4,
};

/**
 * 是否把**对手**的卡面转 180°。
 *
 * 象棋惯例是"双方的子各自朝向本方"，但卡面上有单位名和数值，
 * 转过去对玩家就是一片倒着的字，很容易被当成渲染坏了。
 * 默认 false：所有卡面一律正着显示，谁看都读得懂。
 * 想要传统朝向就改成 true。
 */
export const ROTATE_OPPONENT_CARDS = false;

/** 被将死时卡牌翻倒的方向：顺时针 90° */
export const DEATH_ROTATION_DEG = 90;

/** 将死翻倒动画总时长（毫秒），结算面板等它播完再弹 */
export const DEATH_MS = 1100;

/**
 * 档位（与 src/engine/ai.js 的 LEVELS 对应，这里只放界面用的名称）
 *
 * ⚠️ 小字是**给玩家看的**，不要写技术实现。
 * 以前写过"看五步""会算交换""每步思考 4 秒"这类说法，问题有三：
 *   1. 和技术实际能力对不上（当时预算不够，元帅只搜到第 4 层）；
 *   2. 像开发文档，不像一个游戏该有的语气；
 *   3. 玩家不关心搜索层数，只关心"这个对手是什么感觉"。
 * 所以改成按**战场身份**说话：从刚上战场的新兵，一路到地狱。
 */
export const DIFFICULTY_UI = [
  { id: 1, name: '新兵', desc: '刚上战场，会犯迷糊' },
  { id: 2, name: '老兵', desc: '打过几仗，知道护着自己' },
  { id: 3, name: '军官', desc: '沉得住气，会等你出错' },
  { id: 4, name: '元帅', desc: '东线老手，一步都不肯让' },
  { id: 5, name: '地狱', desc: '它不会犯错，你只能祈祷' },
];

export const sideOfFaction = (factionId) => FACTIONS[factionId]?.side ?? 'red';
export const factionOfSide = (side) => (side === 'red' ? SOVIET : GERMANY);
