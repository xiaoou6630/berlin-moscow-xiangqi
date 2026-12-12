/**
 * 象棋引擎：Alpha-Beta + 静态搜索 + 置换表 + 历史启发。
 *
 * 零依赖、纯 JS、能在浏览器里跑。
 *
 * ── 为什么要有这一版 ──────────────────────────────────────────────
 * 上一版被玩家"一分钟速通元帅"，实测一个**只有 2 层前瞻**的脚本
 * 32 手就能吃掉元帅（约 19 秒）。根因不是参数没调好，是结构性的：
 *
 *   1. **地平线效应**：搜索到固定深度就停在半截局面上做静态评估。
 *      而"老将下一步会被吃"这种威胁要再多搜 1~2 层才看得见，
 *      所以引擎对正在成形的围攻完全无感，直到被吃掉。
 *      → 用**静态搜索（quiescence）**治：只扩展吃子走法，直到局面安静。
 *
 *   2. **评估里没有老将安全**：老将固定 6000 分，被几个子围着也不掉分。
 *      → 加**老将安全项**：数攻击老将的子、看它有几个逃跑格。
 *
 *   3. **超时后返回半截评分污染整棵树**：`if (Date.now() > deadline)
 *      return evaluate(...)` 会把"没搜完的静态分"当成真实分数参与比较。
 *      → 超时改为**抛出哨兵**，整层结果作废、退回上一层。
 *
 *   4. 每层重复搜索、走法排序只有"吃子优先"。
 *      → 置换表（Zobrist）+ 历史启发 + 迭代加深。
 *
 * ── 规则前提 ─────────────────────────────────────────────────────
 * 本项目已去掉"不许送将"，胜负只看**老将被吃**。所以引擎必须
 * 自己珍惜老将 —— 评估项和静态搜索都在保证这一点。
 */
import {
  BLACK,
  FILES,
  RED,
  RANKS,
  fileOf,
  findGeneralIndex,
  idx,
  legalMoves,
  rankOf,
} from './rules.js';

/** 子力价值 */
const VALUE = {
  general: 6000,
  chariot: 900,
  cannon: 450,
  horse: 420,
  advisor: 200,
  elephant: 200,
  pawn: 100,
};

/** 杀棋分（远大于任何子力总和） */
const MATE = 100000;
/** 老将已丢的评估分：很大，但要小于 MATE，避免和"真杀棋"混淆 */
const GENERAL_LOST = 90000;
/** 超时哨兵：不是真实分数，只用来快速退出整层搜索 */
const TIMEOUT = Symbol('timeout');
/** 静态搜索深度上限，防止长串吃子无限递归 */
const QUIESCE_MAX = 8;

const BOARD_SIZE = FILES * RANKS;

/** 供测试/调试读取的搜索信息 */
export const lastInfo = { depth: 0, nodes: 0, ms: 0, score: 0 };

/* ------------------------------------------------------------------ *
 * 位置评估
 * ------------------------------------------------------------------ */

/** 位置加成：过河兵、控制中路等 */
function positional(piece, file, rank) {
  const f = file;
  const r = rank;
  let bonus = 0;
  const centerBonus = 4 - Math.abs(4 - f); // 中路更高

  switch (piece.type) {
    case 'pawn': {
      const advanced = piece.side === RED ? 6 - r : r - 3; // 越大越靠近对方
      bonus += Math.max(0, advanced) * 12 + centerBonus * 2;
      if (piece.side === RED ? r <= 4 : r >= 5) bonus += 20; // 过河
      break;
    }
    case 'horse':
    case 'cannon':
      bonus += centerBonus * 3;
      break;
    case 'chariot':
      bonus += centerBonus * 2;
      break;
    default:
      break;
  }
  return bonus;
}

/* ------------------------------------------------------------------ *
 * 攻击检测（老将安全用，不做完整合法性校验）
 * ------------------------------------------------------------------ */

const opp = (side) => (side === RED ? BLACK : RED);

/**
 * 某格是否被 by 方攻击。
 * 只用于评估，不追求 100% 严谨，但必须覆盖车/炮/马/兵/将
 * 这几种能直接威胁老将的走法。
 */
function attackedBy(board, target, by) {
  const tf = fileOf(target);
  const tr = rankOf(target);

  // 车 / 炮 / 兵 / 将：沿四条直线
  for (let d = 0; d < 4; d++) {
    const df = d === 0 ? 0 : d === 1 ? 0 : d === 2 ? 1 : -1;
    const dr = d === 0 ? 1 : d === 1 ? -1 : 0;
    let f = tf + df;
    let r = tr + dr;
    let blocked = false;
    while (f >= 0 && f < FILES && r >= 0 && r < RANKS) {
      const p = board[idx(f, r)];
      if (p) {
        if (!blocked) {
          if (p.side === by) {
            if (p.type === 'chariot') return true;
            // 将帅照面：同行/同列无遮挡也算威胁（本项目允许照面）
            if (p.type === 'general') return true;
            // 兵：向前一步吃，过河后可横吃
            if (p.type === 'pawn') {
              const df2 = tf - f;
              const dr2 = tr - r;
              if (df2 === 0) {
                const forward = by === RED ? -1 : 1;
                if (dr2 === forward) return true;
              } else if (Math.abs(df2) === 1 && dr2 === 0) {
                const crossed = by === RED ? r <= 4 : r >= 5;
                if (crossed) return true;
              }
            }
          }
          blocked = true;
        } else {
          // 第二个子：炮
          if (p.side === by && p.type === 'cannon') return true;
          break;
        }
      }
      f += df;
      r += dr;
    }
  }

  // 马：8 个方向，注意蹩马腿
  for (let k = 0; k < 8; k++) {
    const df = HORSE_DF[k];
    const dr = HORSE_DR[k];
    const nf = tf + df;
    const nr = tr + dr;
    if (nf < 0 || nf >= FILES || nr < 0 || nr >= RANKS) continue;
    const p = board[idx(nf, nr)];
    if (!p || p.side !== by || p.type !== 'horse') continue;
    // 马腿：从马的位置往目标方向走一格
    const legFile = Math.abs(df) === 2 ? nf + (tf - nf) / 2 : nf;
    const legRank = Math.abs(df) === 2 ? nr : nr + (tr - nr) / 2;
    if (!board[idx(legFile, legRank)]) return true;
  }

  return false;
}

const HORSE_DF = [1, -1, 1, -1, 2, 2, -2, -2];
const HORSE_DR = [2, 2, -2, -2, 1, -1, 1, -1];

/** 老将安全评估：被攻击扣分、逃跑格加分 */
function generalSafety(board, side) {
  let g = -1;
  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = board[i];
    if (p && p.type === 'general' && p.side === side) { g = i; break; }
  }
  if (g < 0) return -GENERAL_LOST; // 老将没了

  const enemy = opp(side);
  let score = 0;

  const attacked = attackedBy(board, g, enemy);
  if (attacked) score -= 900;

  // 逃跑格：九宫内可去的空格，去了不被攻击就算活路。
  // ⚠️ 没被攻击时不必逐个检查 —— 那是纯浪费（每节点要跑 4 次
  // attackedBy，占 evaluate 一大半时间）。只在老将已受威胁时才细算。
  const f = fileOf(g);
  const r = rankOf(g);

  if (!attacked) {
    // 粗略给个"有活动空间"的小分，不做攻击检测
    for (const [df, dr] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const nf = f + df;
      const nr = r + dr;
      if (nf < 3 || nf > 5) continue;
      if (side === RED ? nr < 7 || nr > 9 : nr < 0 || nr > 2) continue;
      const occupant = board[idx(nf, nr)];
      if (!occupant || occupant.side !== side) score += 8;
    }
    return score;
  }

  for (const [df, dr] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    const nf = f + df;
    const nr = r + dr;
    if (nf < 3 || nf > 5) continue;
    if (side === RED ? nr < 7 || nr > 9 : nr < 0 || nr > 2) continue;
    const nid = idx(nf, nr);
    const occupant = board[nid];
    if (occupant && occupant.side === side) continue;
    score += attackedBy(board, nid, enemy) ? -25 : 40;
  }

  return score;
}

/* ------------------------------------------------------------------ *
 * 进攻压力（"会不会主动进攻"就靠这一项）
 * ------------------------------------------------------------------ */

/**
 * 各子力参与进攻的权重。
 * 士/象/将不参与（它们过不了河、也出不了九宫），所以不列。
 */
const PRESSURE = {
  chariot: 62,
  cannon: 46,
  horse: 46,
  pawn: 26,
};

/** 正在"将军"的额外分：对方必须应，这是最硬的先手 */
const CHECK_PRESSURE = 220;

/**
 * side 方对**对方九宫**的压迫程度。
 *
 * ⚠️ 这一项是后加的，原因很具体：
 * 之前的评估只有"子力 + 一点点位置"，**完全没有"怎么赢"的信息**。
 * 结果就是玩家反馈的那种体验 —— 你子力全送光了，AI 已经领先 5000 分，
 * 但它照样在那儿慢慢挪炮发展子力，**不会主动压上**。
 * 因为它算不出"更靠近你的老将"有什么价值，分已经够高了，怎么走都一样。
 *
 * 这里做三件事：
 *   1. **子力压过河**：越靠近对方老将，压迫分越高（按曼哈顿距离线性衰减）
 *   2. **控制对方九宫**：车炮马进入对方半场、逼近九宫时额外加权
 *   3. **正在将军**：直接给一笔大分（对方必须应，等于白得一步先手）
 *
 * 性能：O(90) 的纯算术，只有最后 1 次 attackedBy。
 */
function attackPressure(board, side) {
  const enemy = opp(side);
  const g = findGeneralIndex(board, enemy);
  if (g < 0) return 0; // 对方老将已经没了，没什么好压的

  const gf = fileOf(g);
  const gr = rankOf(g);
  let pressure = 0;

  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = board[i];
    if (!p || p.side !== side) continue;
    const w = PRESSURE[p.type];
    if (!w) continue; // 士/象/将不参与进攻

    const f = fileOf(i);
    const r = rankOf(i);
    const dist = Math.abs(f - gf) + Math.abs(r - gr);
    if (dist > 6) continue; // 太远，够不成威胁，别浪费分

    // 距离越近压迫越大（dist=0 满额，dist=6 只剩 1/7）
    pressure += (w * (7 - dist)) / 7;

    // 已过河：能真的打到对方半场了，额外加权
    const crossed = side === RED ? r <= 4 : r >= 5;
    if (crossed) pressure += w * 0.5;
  }

  // 正在将军：对方非应不可
  if (attackedBy(board, g, side)) pressure += CHECK_PRESSURE;

  return pressure;
}

/* ------------------------------------------------------------------ *
 * 局面评估
 * ------------------------------------------------------------------ */

/** 从走子方视角评估局面（正数 = 走子方占优） */
export function evaluate(state, side) {
  let score = 0;
  let myMaterial = 0;
  let oppMaterial = 0;
  const board = state.board;
  const enemy = opp(side);

  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = board[i];
    if (!p) continue;
    const v = VALUE[p.type] + positional(p, fileOf(i), rankOf(i));
    if (p.side === side) {
      score += v;
      myMaterial += VALUE[p.type];
    } else {
      score -= v;
      oppMaterial += VALUE[p.type];
    }
  }

  // 双方老将安全（相对分）
  score += generalSafety(board, side);
  score -= generalSafety(board, enemy);

  /*
   * 进攻倾向：**只在子力领先时才积极压上**。
   *
   * 这是刻意的取舍。如果无条件奖励进攻，引擎会在均势时也乱冲，
   * 白白送子 —— 那就退回到"能被速通"的老毛病了。
   * 用子力差做系数，效果正好是玩家想要的那种"看对手不行就下狠手"：
   *   - 均势（差 0）      → 系数 0.6，正常经营，不乱冲
   *   - 领先一车（900）   → 系数 1.6，全力压上
   *   - 落后（差 < 0）    → 系数 0.6，先稳住别浪
   */
  const edge = myMaterial - oppMaterial;
  const aggression = Math.max(0, Math.min(1, edge / 900));
  const weight = 0.6 + aggression;

  score += (attackPressure(board, side) - attackPressure(board, enemy)) * weight;

  return score;
}

/* ------------------------------------------------------------------ *
 * Zobrist 哈希（置换表用，必须够快：不做字符串拼接）
 * ------------------------------------------------------------------ */

const TYPE_ORDER = ['general', 'advisor', 'elephant', 'horse', 'chariot', 'cannon', 'pawn'];
const TYPE_IDX = Object.fromEntries(TYPE_ORDER.map((t, i) => [t, i]));
const SIDE_IDX = { [RED]: 0, [BLACK]: 1 };

/** 确定性伪随机（xorshift），保证每次加载哈希一致 */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s >>> 0;
  };
}

const rng = makeRng(0x9e3779b9);
/** Z[typeIdx][sideIdx] → Int32Array(BOARD_SIZE) */
const Z = TYPE_ORDER.map(() => [0, 1].map(() => {
  const arr = new Int32Array(BOARD_SIZE);
  for (let i = 0; i < BOARD_SIZE; i++) arr[i] = rng() | 0;
  return arr;
}));
const Z_TURN = rng() | 0;

/** 整盘哈希（只在根节点算一次，之后靠 makeMove 增量维护） */
export function hashState(state) {
  let h = 0;
  const board = state.board;
  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = board[i];
    if (!p) continue;
    h ^= Z[TYPE_IDX[p.type]][SIDE_IDX[p.side]][i];
  }
  if (state.turn === BLACK) h ^= Z_TURN;
  return h | 0;
}

/* ------------------------------------------------------------------ *
 * 走法排序
 * ------------------------------------------------------------------ */

/** 历史启发表：index = from * 90 + to */
const history = new Int32Array(BOARD_SIZE * BOARD_SIZE);

function scoreMove(state, move) {
  const target = state.board[move.to];
  if (!target) return history[move.from * BOARD_SIZE + move.to] | 0;
  // MVV-LVA：优先用小子吃大子
  const attacker = state.board[move.from];
  const av = attacker ? VALUE[attacker.type] : 0;
  return 1000000 + VALUE[target.type] * 10 - av;
}

function ordered(state, moves) {
  return moves
    .map((m) => ({ m, s: scoreMove(state, m) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.m);
}

/* ------------------------------------------------------------------ *
 * 棋盘操作（增量维护哈希）
 * ------------------------------------------------------------------ */

function makeMove(state, move) {
  const board = state.board.slice();
  const moving = board[move.from];
  const captured = board[move.to];

  let h = state.hash | 0;
  const ti = TYPE_IDX[moving.type];
  const si = SIDE_IDX[moving.side];
  h ^= Z[ti][si][move.from];
  h ^= Z[ti][si][move.to];
  if (captured) h ^= Z[TYPE_IDX[captured.type]][SIDE_IDX[captured.side]][move.to];
  h ^= Z_TURN;

  board[move.to] = moving;
  board[move.from] = null;
  return { board, turn: state.turn === RED ? BLACK : RED, hash: h | 0, history: [] };
}

/* ------------------------------------------------------------------ *
 * 置换表
 * ------------------------------------------------------------------ */

const TT_BITS = 18;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
const ttKey = new Int32Array(TT_SIZE);
const ttDepth = new Int8Array(TT_SIZE);
const ttFlag = new Int8Array(TT_SIZE); // 0=空 1=精确 2=下界 3=上界
const ttScore = new Int32Array(TT_SIZE);
const ttMove = new Int32Array(TT_SIZE);
const ttGen = new Int16Array(TT_SIZE); // 代际：避免上一步的残留污染

let ttGeneration = 0;

function ttNewGeneration() {
  ttGeneration = (ttGeneration + 1) & 0x7fff;
}

/* ------------------------------------------------------------------ *
 * 搜索
 * ------------------------------------------------------------------ */

let nodeCount = 0;

/** 当前走子方是否还有老将 */
function hasGeneral(board, side) {
  for (let i = 0; i < BOARD_SIZE; i++) {
    const p = board[i];
    if (p && p.type === 'general' && p.side === side) return true;
  }
  return false;
}

/**
 * 静态搜索：只走吃子，直到局面安静。
 * 这是治"地平线效应"的关键 —— 搜索不会停在"我正在被吃"的半截局面上。
 */
function quiesce(state, side, alpha, beta, deadline, qd) {
  nodeCount++;
  if (Date.now() > deadline) throw TIMEOUT;
  if (!hasGeneral(state.board, side)) return -MATE;
  if (!hasGeneral(state.board, opp(side))) return MATE;

  const standPat = evaluate(state, side);
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;
  if (qd >= QUIESCE_MAX) return standPat;

  // 只看吃子走法
  const moves = legalMoves(state, state.turn).filter((m) => state.board[m.to]);
  if (moves.length === 0) return standPat;

  const maximizing = state.turn === side;

  for (const move of ordered(state, moves)) {
    const child = makeMove(state, move);
    const value = quiesce(child, side, alpha, beta, deadline, qd + 1);
    if (maximizing) {
      if (value >= beta) return beta;
      if (value > alpha) alpha = value;
    } else {
      if (value <= alpha) return alpha;
      if (value < beta) beta = value;
    }
  }
  return maximizing ? alpha : beta;
}

/**
 * Alpha-Beta 搜索（带置换表）。
 * 超时时抛 TIMEOUT 哨兵，由调用方丢弃整层结果。
 */
function search(state, side, depth, alpha, beta, deadline, ply) {
  nodeCount++;
  if (Date.now() > deadline) throw TIMEOUT;

  // 老将已被吃 → 直接判负（带 ply 让"更快被杀"更差）
  if (!hasGeneral(state.board, state.turn)) {
    return state.turn === side ? -MATE + ply : MATE - ply;
  }

  const key = state.hash | 0;
  const slot = (key >>> 0) & TT_MASK;

  // 置换表命中
  if (ttGen[slot] === ttGeneration && ttKey[slot] === key) {
    if (ttDepth[slot] >= depth) {
      const f = ttFlag[slot];
      const s = ttScore[slot];
      if (f === 1) return s;
      if (f === 2 && s >= beta) return s;
      if (f === 3 && s <= alpha) return s;
    }
  }

  const moves = legalMoves(state, state.turn);
  if (moves.length === 0) {
    // 无子可走：本项目规则下不判负，只是没得走
    return 0;
  }

  if (depth <= 0) {
    return quiesce(state, side, alpha, beta, deadline, 0);
  }

  const maximizing = state.turn === side;
  const alphaOrig = alpha;
  let best = maximizing ? -Infinity : Infinity;
  let bestMove = null;

  // 置换表里的走法优先，其次按 MVV-LVA / 历史分
  const sorted = ordered(state, moves);
  if (ttGen[slot] === ttGeneration && ttKey[slot] === key && ttMove[slot]) {
    const target = ttMove[slot];
    const at = sorted.findIndex((m) => m.from * BOARD_SIZE + m.to === target);
    if (at > 0) sorted.unshift(sorted.splice(at, 1)[0]);
  }

  for (const move of sorted) {
    const child = makeMove(state, move);
    const value = search(child, side, depth - 1, alpha, beta, deadline, ply + 1);
    if (maximizing) {
      if (value > best) { best = value; bestMove = move; }
      if (best > alpha) alpha = best;
    } else {
      if (value < best) { best = value; bestMove = move; }
      if (best < beta) beta = best;
    }
    if (beta <= alpha) {
      // 剪枝：给非吃子走法记历史分（吃子走法已有 MVV-LVA）
      if (!state.board[move.to]) {
        history[move.from * BOARD_SIZE + move.to] += depth * depth;
      }
      break;
    }
  }

  // 存置换表
  const flag = best <= alphaOrig ? 3 : best >= beta ? 2 : 1;
  ttKey[slot] = key;
  ttDepth[slot] = depth;
  ttFlag[slot] = flag;
  ttScore[slot] = best;
  ttMove[slot] = bestMove ? bestMove.from * BOARD_SIZE + bestMove.to : 0;
  ttGen[slot] = ttGeneration;

  return best;
}

/* ------------------------------------------------------------------ *
 * 档位
 * ------------------------------------------------------------------ */

/** 可调档位 */
export const LEVELS = [
  { id: 1, name: '新兵', depth: 2, timeMs: 250, random: 0.35 },
  { id: 2, name: '老兵', depth: 3, timeMs: 500, random: 0.15 },
  { id: 3, name: '军官', depth: 4, timeMs: 900, random: 0.05 },
  { id: 4, name: '元帅', depth: 6, timeMs: 1600, random: 0 },
  { id: 5, name: '地狱', depth: 9, timeMs: 4000, random: 0 },
];

/**
 * 选一步棋。
 * @param {object} state 当前局面
 * @param {number|object} level 档位 id 或档位对象
 * @returns {?{from:number,to:number}}
 */
export function chooseMove(state, level = 2) {
  const cfg = typeof level === 'object' ? level : LEVELS.find((l) => l.id === level) ?? LEVELS[1];
  const rootMoves = legalMoves(state, state.turn);
  if (rootMoves.length === 0) return null;
  if (rootMoves.length === 1) return rootMoves[0];

  const side = state.turn;

  // 低档位随机放水
  if (cfg.random > 0 && Math.random() < cfg.random) {
    return rootMoves[Math.floor(Math.random() * rootMoves.length)];
  }

  const startMs = Date.now();
  const deadline = startMs + (cfg.timeMs ?? 500);

  ttNewGeneration();
  history.fill(0);
  nodeCount = 0;

  // 根节点必须有 hash（调用方传进来的 state 可能没有）
  const root = state.hash != null ? state : { ...state, hash: hashState(state) };

  let best = rootMoves[0];
  let bestScore = 0;
  let reachedDepth = 0;

  // 迭代加深：每层完整搜完才采用；超时则丢弃该层，退回上一层
  for (let depth = 1; depth <= cfg.depth; depth++) {
    let localBest = null;
    let localScore = -Infinity;

    try {
      const sorted = ordered(root, rootMoves);
      // 上一层的首选走法先搜，配合置换表能大幅提高剪枝率
      if (best) {
        const at = sorted.findIndex((m) => m.from === best.from && m.to === best.to);
        if (at > 0) sorted.unshift(sorted.splice(at, 1)[0]);
      }

      for (const move of sorted) {
        const child = makeMove(root, move);
        const value = search(child, side, depth - 1, -Infinity, Infinity, deadline, 1);
        if (value > localScore) {
          localScore = value;
          localBest = move;
        }
      }
    } catch (err) {
      if (err === TIMEOUT) break; // 该层作废，保留上一层结果
      throw err;
    }

    if (localBest) {
      best = localBest;
      bestScore = localScore;
      reachedDepth = depth;
      if (localScore > MATE - 1000) break; // 已找到必杀
    }
  }

  lastInfo.depth = reachedDepth;
  lastInfo.nodes = nodeCount;
  lastInfo.ms = Date.now() - startMs;
  lastInfo.score = bestScore;

  return best;
}
