// チャートに描く図形（水平線・垂直線・トレンドライン・ポリライン・チャネル・長方形・フィボナッチ・フィボナッチ・エクスパンション）。
// 位置は時刻（UTC）と価格で持つので、時間足を切り替えても同じ場所に残る。
// 操作は MT4 と同じ: ツールを選んでチャートをドラッグ（またはクリック 2 回）で描く。
// ポリラインはクリックで点を足していき、ダブルクリック・Enter・Esc で終わる。
// エクスパンションは A→B をドラッグ（クリック 2 回）した後、もう 1 回クリックして C を置く。
// 描いた後はクリックで選択、ドラッグで移動、端の四角で形を変える、Delete キーか右クリックで消す。

import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  Logical,
} from 'lightweight-charts';
import type { TimeMapper } from './mapper';
import { TIMEFRAMES } from '../core/candles';

export type DrawingKind = 'hline' | 'vline' | 'trend' | 'poly' | 'channel' | 'rect' | 'fibo' | 'fiboexp' | 'text' | 'rrbuy' | 'rrsell' | 'stamp';

export interface Drawing {
  id: string;
  kind: DrawingKind;
  /**
   * 時刻（UTC ミリ秒）と価格。リスクリワード（買い・売り）は 3 点: [0] エントリー（始まりの時刻と価格）、[1] 利確（終わりの時刻と価格）、[2] 損切（価格。時刻は [0] と同じ）。
   * 水平線・垂直線は 1 点、チャネルは 3 点（3 点目は平行線の位置）、エクスパンションは 3 点（A・B・C）、ポリラインは 2 点以上、ほかは 2 点 */
  points: { t: number; p: number }[];
  /** 描いた時間足以外のとき（以前の保存）の色 */
  color: string;
  /** 描いた時間足。色はこの時間足の色になる（「図形の色」で時間足ごとに決める） */
  tf?: string;
  /** 右へ延ばすか（レイ。MT4 と同じ）。トレンドラインとチャネルだけ。無ければチャネルは延ばす・トレンドラインは延ばさない。右上の欄の R で切り替える（チャネルはダブルクリックでも） */
  ray?: boolean;
  /** この図形の線の太さ（1〜4）。無ければ種類ごとの太さ（「色」で決める） */
  width?: number;
  /** この図形の線の種類。無ければ実線 */
  style?: LineKind;
  /** この図形だけの色（右上の欄の登録した色から選ぶ）。無ければ描いた時間足の色 */
  custom?: string;
  /**
   * アラート（水平線だけ。右クリックの「アラート」か、右上の欄の 🔔）。ライブで価格（Bid）がこの線に届いたら鳴らし、線ごと消す（MT4 と同じく 1 回だけ）。
   * アラートの線は、ふつうの水平線と見分けられ邪魔にならないよう、右端の短い赤い点線だけにする（MT4 と同じ。2026-11-26）
   */
  alert?: boolean;
  /** トレード済みの印（☑）を置いた時間足。それより長い時間足では、印を足の高値の上へよけて出す */
  stampTf?: string;
  /** ロック（右上の欄の 🔒）。動かす・大きさを変える・消すができない（選んで太さ・色などを変えるのはできる）。全消去でも残す */
  locked?: boolean;
  /** 同じポリラインで引いた線の印（Shift + 右クリックでまとめて消すため）。2026-11-30 より前の線には無い */
  poly?: string;
  /** テキストの中身（改行も入る）。点は文字の左上 */
  text?: string;
  /** テキストの文字の大きさ（px）。4 隅のつまみで拡大・縮小する。無ければ太さ 1〜4 から（TEXT_SIZES） */
  fontSize?: number;
  /** テキストの枠の幅・高さ（px）。左右・上下の辺のつまみで決める。幅を決めると、その幅で折り返す */
  boxW?: number;
  boxH?: number;
  /** テキストを吹き出しにする（右上の欄の 💬）。しっぽの先は 2 つ目の点（時刻と価格） */
  callout?: boolean;
  /**
   * 吹き出しの本体（文字の左上）の位置を、しっぽの先からの画面の距離（px）で持つ。時間足を変えても形が変わらない
   * （本体も時刻と価格で持つと、M1 と H1 で本体としっぽの先の離れ方が何十倍も変わるため。2026-10-27）
   */
  offset?: { x: number; y: number };
  /**
   * 吹き出しをいつも開いておく（吹き出しの右上の 📌 を押す）。無ければ、ふだんはしっぽの先の近くに小さな印だけ出し、
   * 印にマウスを乗せたとき・選んでいるときだけ開く（チャートがコメントで埋まらないように。2026-11-02）
   */
  pinned?: boolean;
  /** 描いた日時（UTC ミリ秒。リプレイの時刻ではなく本当の日時）。テキストはマウスを乗せると右下にうっすら出す */
  created?: number;
}

/** テキストの枠の線と文字の間（px） */
const TEXT_PAD = 3;
/** 吹き出しの塗りの色（初め。欄の色を選ぶとその色）と、吹き出しの縁と文字の間・角の丸み（px） */
const CALLOUT_FILL = '#f3efe0';
const CALLOUT_PAD = 8;
const CALLOUT_RADIUS = 8;
const textPad = (d: Drawing) => (d.callout ? CALLOUT_PAD : TEXT_PAD);
/** たたんだ吹き出しの印の半径と、しっぽの先から印の真ん中までの距離（px。先の足を隠さないよう、本体の方へずらす） */
const MARK_R = 8;
const MARK_GAP = 14;
/** 吹き出しの右上の 📌 の、本体の右上の角からのずれと、押せる半径（px。角のつまみと重ならないよう外へ出す） */
const PIN_DX = 11;
const PIN_DY = 1;
const PIN_R = 9;
/** 開いている吹き出しにマウスが乗っているとみなす、本体・しっぽの周りの幅（px）と、外れてからたたむまでの時間（ms） */
const OPEN_MARGIN = 12;
const OPEN_TAIL = 16;
const CLOSE_DELAY = 300;

/** 色が明るいか（吹き出しの文字を黒にするか白にするか決める） */
function isLight(color: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(color);
  if (!m) return true;
  const n = parseInt(m[1], 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6;
}

/**
 * 吹き出しのしっぽの付け根の 2 点。四角（x0〜x1・y0〜y1）の辺のうち、先（tip）に一番近い辺の上に置く。
 * 先が四角の中なら null（しっぽを描かない）
 */
function calloutTail(x0: number, y0: number, x1: number, y1: number, tip: Px): [Px, Px] | null {
  const r = CALLOUT_RADIUS;
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
  if (tip.y > y1 || tip.y < y0) {
    const y = tip.y > y1 ? y1 : y0;
    const hw = Math.min(10, (x1 - x0) / 4);
    const cx = clamp(tip.x, x0 + r + hw, x1 - r - hw);
    return [{ x: cx - hw, y }, { x: cx + hw, y }];
  }
  if (tip.x > x1 || tip.x < x0) {
    const x = tip.x > x1 ? x1 : x0;
    const hw = Math.min(10, (y1 - y0) / 4);
    const cy = clamp(tip.y, y0 + r + hw, y1 - r - hw);
    return [{ x, y: cy - hw }, { x, y: cy + hw }];
  }
  return null;
}

/** text を幅 maxW で折り返した行（maxW が無ければ改行だけで分ける）。日本語に合わせて 1 文字ずつ折り返す */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number | undefined): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!maxW) {
      out.push(para);
      continue;
    }
    let line = '';
    for (const ch of para) {
      if (line && ctx.measureText(line + ch).width > maxW) {
        out.push(line);
        line = ch;
      } else line += ch;
    }
    out.push(line);
  }
  return out;
}

/** テキストの文字の大きさ（px）。線の太さ 1〜4 をこの大きさにする（右上の欄の丸 4 つで選ぶ） */
export const TEXT_SIZES = [11, 13, 16, 20];
const textSize = (width: number) => TEXT_SIZES[Math.max(1, Math.min(4, width)) - 1];

/** 右上の欄に並べる色（初期値。「＋」で足し、右クリックで消す） */
export const DEFAULT_PALETTE = ['#f85149', '#3fb950', '#4493f8', '#e5a50a', '#a371f7', '#ffffff'];

/** レイ（右へ延ばす）を切り替えられる図形 */
export const hasRay = (kind: DrawingKind) => kind === 'trend' || kind === 'channel';
/** 右へ延ばしているか（決めていなければ、チャネルは延ばす・トレンドラインは延ばさない） */
export const rayOn = (d: Drawing) => d.ray ?? d.kind === 'channel';

/** 線の種類（図形を選んだときに右上の欄で変える） */
export type LineKind = 'solid' | 'dotted' | 'dashed';
export const LINE_KINDS: LineKind[] = ['solid', 'dotted', 'dashed'];
/** 線の種類の点線の間隔（太さに合わせて伸ばす） */
export function lineDash(kind: LineKind | undefined, width: number): number[] {
  if (kind === 'dotted') return [width, width * 2];
  if (kind === 'dashed') return [width * 4, width * 3];
  return [];
}

/** 図形の線の太さ（初期値） */
export const DEFAULT_LINE_WIDTH = 2;
/** 図形の種類ごとの線の太さの初期値（フィボは水準の線が多いので細く。2026-10-26） */
export const defaultLineWidth = (kind: DrawingKind) => (kind === 'fibo' || kind === 'fiboexp' ? 1 : DEFAULT_LINE_WIDTH);

/** 時間足ごとの図形の色（初期値） */
export const DEFAULT_TF_COLORS: Record<string, string> = {
  M1: '#9a9a9a',
  M5: '#3fb950',
  M15: '#4493f8',
  M30: '#39c5cf',
  H1: '#a371f7',
  H4: '#f85149',
  D1: '#e5a50a',
  W1: '#db61a2',
  MN: '#d29922',
};

export const DRAWING_LABELS: Record<DrawingKind, string> = {
  hline: '水平線',
  vline: '垂直線',
  trend: 'トレンドライン',
  poly: 'ポリライン',
  channel: 'チャネル',
  rect: '長方形',
  fibo: 'フィボナッチ',
  fiboexp: 'フィボナッチ・エクスパンション',
  text: 'テキスト',
  rrbuy: 'リスクリワード（買い）',
  rrsell: 'リスクリワード（売り）',
  stamp: 'トレード済みの印',
};

const COLORS: Record<DrawingKind, string> = {
  hline: '#e5a50a',
  vline: '#9a9a9a',
  trend: '#4493f8',
  poly: '#4493f8',
  channel: '#3fb950',
  rect: '#a371f7',
  fibo: '#e5a50a',
  fiboexp: '#e5a50a',
  text: '#e6edf3',
  rrbuy: '#9aa4b2',
  rrsell: '#9aa4b2',
  stamp: '#ff6b6b',
};

/** リスクリワードの図形か */
/** ダブルクリックでロックを切り替える図形（フィボ・テキスト・チャネルはダブルクリックに別の働きがある） */
const LOCK_ON_DOUBLE = new Set<DrawingKind>(['hline', 'vline', 'trend', 'poly', 'rect', 'rrbuy', 'rrsell', 'stamp']);

export const isRR = (kind: DrawingKind) => kind === 'rrbuy' || kind === 'rrsell';
/** リスクリワードの利益側・損失側の塗りと文字の札の色（TradingView のロング・ショートポジションに近い色） */
const RR_PROFIT = '38, 166, 154';
const RR_LOSS = '239, 83, 80';
/** 置いたときの、エントリーから損切までの高さ（px。利確はその 2 倍）と、横の長さ（足の本数） */
const RR_PLACE_RISK_PX = 40;
const RR_PLACE_BARS = 40;

/** MT4 の既定と同じ。0 が 2 点目、100 が 1 点目（「水準」で変えられる。これは初期値） */
export const FIBO_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 1, 1.618];

/** エクスパンションの水準の初期値（MT4 の既定と同じ）。C から A→B の値幅 × 水準だけ B の向きに進んだ価格 */
export const FIBO_EXP_LEVELS = [0.618, 1, 1.618];

/**
 * 画面で入れた水準（% の値。61.8 など）を、図形に使う割合（0.618）にする。
 * 数でないもの・重なるものは除き、小さい順に並べる
 */
export function levelsFromPercents(values: readonly number[]): number[] {
  const out = values.filter((v) => Number.isFinite(v)).map((v) => Math.round(v * 1e4) / 1e6);
  return [...new Set(out)].sort((x, y) => x - y);
}

/** エクスパンションの水準の価格 */
export function fiboExpPrice(a: number, b: number, c: number, level: number): number {
  return c + (b - a) * level;
}

const HIT = 6;
/** アラートの線の長さ（右端から。px）と色 */
const ALERT_LEN = 90;
export const ALERT_COLOR = '#ffffff';
const HANDLE = 4;
/** マグネットが吸い付く距離（px） */
const MAGNET = 15;

interface Px {
  x: number;
  y: number;
}

/** 行のダブルクリックで指定した取引のリスクリワード（DrawingManager.tradeBox） */
interface TradeBox {
  d: Drawing;
  hasTp: boolean;
  hasSl: boolean;
  /** 実際の決済（時刻 UTC・価格）。保有中なら無い */
  close?: { t: number; p: number };
}

function onePoint(kind: DrawingKind) {
  return kind === 'hline' || kind === 'vline' || kind === 'text' || kind === 'stamp';
}

/** トレード済みの印（☑）の四角の半分の大きさ（px）。右上の欄の丸 4 つ（太さ 1〜4）で大きさを変える */
const stampRadius = (width: number) => 10 + width * 4;

/**
 * つまみの位置。長方形は 4 隅（2 = A の時刻・B の価格、3 = B の時刻・A の価格）。
 * リスクリワードは 0 = エントリー（左端）、1 = 利確、2 = 損切（どちらも左端）、3 = 終わり（右端。エントリーの高さ）。ほかは点そのもの
 */
function handlesOf(kind: DrawingKind, pts: Px[]): Px[] {
  if (isRR(kind) && pts.length >= 3) {
    const [a, b, c] = pts;
    return [a, { x: a.x, y: b.y }, { x: a.x, y: c.y }, { x: b.x, y: a.y }];
  }
  if (kind !== 'rect' || pts.length < 2) return pts;
  const [a, b] = pts;
  return [a, b, { x: a.x, y: b.y }, { x: b.x, y: a.y }];
}

function distToSegment(p: Px, a: Px, b: Px): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const u = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
  return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
}

/** a→b の直線を画面の右端（b が左なら左端）まで延ばした点 */
function rayEnd(a: Px, b: Px, w: number): Px {
  if (b.x === a.x) return b;
  const x = b.x > a.x ? w : 0;
  return { x, y: a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) };
}

/** 描いている途中（A→B をドラッグしている間）のチャネルの平行線の位置。描き終えたときと同じ、基準線の 40px 下 */
const CHANNEL_PREVIEW_DY = 40;

/** チャネルの平行線の、基準線からの縦のずれ（px）。C がまだ無ければ（描いている途中）決まった幅 */
function channelOffset(a: Px, b: Px, c: Px | null | undefined): number {
  if (!c) return CHANNEL_PREVIEW_DY;
  const base = b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x);
  return c.y - base;
}

/**
 * つながった線（Shift + 右クリックでまとめて消す）。同じポリラインで引いた線（poly が同じ）。
 * poly の無い前の線は、同じ時間足で端の点がぴったり重なるものをたどる（時間足が違う線は、マグネットで同じ高値に
 * 付いていても別の線とみなす）
 */
export function connectedLines(list: readonly Drawing[], id: string): Drawing[] {
  const start = list.find((d) => d.id === id);
  if (!start || start.kind !== 'trend') return [];
  if (start.poly) return list.filter((d) => d.kind === 'trend' && d.poly === start.poly);
  const key = (p: { t: number; p: number }) => `${p.t}:${p.p}`;
  const rest = new Set(list.filter((d) => d.kind === 'trend' && !d.poly && d.tf === start.tf && d !== start));
  const out = [start];
  for (let k = 0; k < out.length; k++) {
    const ends = new Set(out[k].points.map(key));
    for (const d of rest)
      if (d.points.some((p) => ends.has(key(p)))) {
        out.push(d);
        rest.delete(d);
      }
  }
  return out;
}

export const LOCKED_NOTICE = 'ロック中なので変えられません（🔒 を押すと外れます）';

/** 打った価格を読む（全角・桁区切りのカンマも読む）。読めない・0 以下なら null */
export function parsePrice(text: string, digits: number): number | null {
  const v = text.normalize('NFKC').replace(/[,\s]/g, '');
  if (!/^\d*\.?\d*$/.test(v)) return null;
  const n = Number(Number(v).toFixed(digits));
  return n > 0 ? n : null;
}

/** 数値で決められる点の名前（番号は points の番号）。無い図形は空 */
export function priceFields(kind: DrawingKind): { k: number; name: string }[] {
  if (kind === 'hline') return [{ k: 0, name: '価格' }];
  if (!isRR(kind)) return [];
  return [
    { k: 0, name: '建値' },
    { k: 1, name: '利確' },
    { k: 2, name: '損切' },
  ];
}

/** 図形の k 番目の点を、この価格にしてよいか。だめなら理由（リスクリワードの利確・損切が、建値の反対側に来るとき） */
export function priceProblem(d: Drawing, k: number, price: number): string | null {
  if (!isRR(d.kind)) return null;
  const p = d.points.map((pt, i) => (i === k ? price : pt.p));
  const buy = d.kind === 'rrbuy';
  const side = buy ? '買い' : '売り';
  // 変えた点に関わる組だけを見る
  if (k !== 2 && !(buy ? p[1] > p[0] : p[1] < p[0])) return `${side}なので、利確は建値より${buy ? '上' : '下'}の価格にしてください`;
  if (k !== 1 && !(buy ? p[2] < p[0] : p[2] > p[0])) return `${side}なので、損切は建値より${buy ? '下' : '上'}の価格にしてください`;
  return null;
}

export class DrawingManager implements ISeriesPrimitive<Time> {
  drawings: Drawing[] = [];
  private mainId: string | null = null;
  /** ⌘ + クリックで一緒に選んでいる図形（mainId のほかに）。2026-11-30 */
  private also = new Set<string>();

  get selectedId(): string | null {
    return this.mainId;
  }

  /** 選び直すと、一緒に選んでいた図形は外れる */
  set selectedId(id: string | null) {
    this.mainId = id;
    this.also.clear();
  }

  /** 選んでいる図形すべて */
  selectedAll(): Drawing[] {
    return this.drawings.filter((d) => d.id === this.mainId || this.also.has(d.id));
  }

  /** before（ドラッグの前に選んでいた図形）に id を足す・もうあれば外す */
  private toggleSelect(id: string, before: string[]) {
    const ids = before.includes(id) ? before.filter((x) => x !== id) : [...before, id];
    this.selectedId = ids.pop() ?? null;
    for (const x of ids) this.also.add(x);
    this.refresh();
  }

  /** 選んでいるツール。null は通常のカーソル */
  tool: DrawingKind | null = null;
  digits = 3;
  /** このチャートの時間足（新しく描いた図形に記録する） */
  tf = 'M15';
  /** 図形の色（時間足ごとの色を main.ts で決める） */
  colorOf: (d: Drawing) => string = (d) => (d.tf ? (DEFAULT_TF_COLORS[d.tf] ?? d.color) : d.color);
  /** 図形の種類ごとの線の太さ（「色・太さ」で決める。選んでいるときは 1 太くする） */
  widthOf: (kind: DrawingKind) => number = defaultLineWidth;
  /** 描き直すたびに呼ぶ（選んでいる図形が変わったら、右上の太さ・線の種類の欄を出す・消すため） */
  onRefresh: () => void = () => {};

  /** 選んでいる図形（無ければ null） */
  selected(): Drawing | null {
    return this.drawings.find((x) => x.id === this.selectedId) ?? null;
  }

  /** 図形の線の太さ（その図形で決めていなければ種類ごとの太さ） */
  lineWidthOf(d: Drawing): number {
    return d.width ?? this.widthOf(d.kind);
  }
  /** フィボナッチ・エクスパンションの水準（main.ts で「水準」の設定を渡す） */
  levelsOf: (kind: 'fibo' | 'fiboexp') => readonly number[] = (k) => (k === 'fibo' ? FIBO_LEVELS : FIBO_EXP_LEVELS);
  /** フィボナッチの図形をダブルクリックしたとき（水準の設定を開く） */
  onEditLevels: (kind: 'fibo' | 'fiboexp') => void = () => {};
  onChange: () => void = () => {};
  onToolChange: (tool: DrawingKind | null) => void = () => {};

  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: () => void = () => {};
  private drag: {
    id: string;
    handle: number;
    start: { l: number; p: number };
    orig: { l: number; p: number }[];
    moved: boolean;
    creating: boolean;
    /** ⌘ を押しながらつかんで作ったコピーのとき、元の図形の ID（動かさずに離したらコピーをやめる） */
    copyOf?: string;
    /** ⌘ を押しながらつかんだとき、選ぶ・外す図形と、その前に選んでいた図形（動かさずに離したら切り替える） */
    toggle?: { id: string; before: string[] };
    /** テキストのつまみをつかんだときの枠（px）と文字の大きさ */
    text?: { x: number; y: number; w: number; h: number; size: number; boxW?: number; boxH?: number; mx: number; my: number };
  } | null = null;
  /** クリック 2 回で描く途中（1 点目を置いた後） */
  private placing: string | null = null;
  /** 描いている途中のポリライン（最後の点はマウスに付いてくる仮の点） */
  private polyId: string | null = null;
  /** ポリラインを終えた時刻（その直後のダブルクリックを無視する） */
  private polyEndedAt = 0;

  constructor(
    private readonly el: HTMLElement,
    private readonly mapper: TimeMapper,
  ) {
    // テキストを打つ欄の中のクリック・ダブルクリック・右クリックは、欄にそのまま任せる（図形をつかむ処理に回すと、
    // 既定の動きが止まって、欄の中にカーソルを置けなくなる）
    const inEditor = (e: Event) => !!(e.target as Element | null)?.closest?.('.draw-text-edit');
    // ダブルクリックは、押した間隔と位置でも自分で見分ける。iPad の Safari（マウス）は dblclick を出さないことがあり、
    // 水平線のロックなどがダブルクリックで切り替わらなかった（2026-11-23）。
    // dblclick が届く所（Mac）では、自分で見分けた分と 2 回にならないよう、dblclick が届いたらそちらだけを使う
    let lastDown = { t: 0, x: 0, y: 0 };
    let ownDoubleAt = 0;
    let nativeDouble = false;
    el.addEventListener(
      'mousedown',
      (e) => {
        if (inEditor(e)) return;
        // 価格を打っている途中にチャートを押したら、打つのをやめる（図形の上の押しは既定の動きを止めるので、自分で外す）
        const typing = document.activeElement;
        if (typing instanceof HTMLInputElement && typing.closest('.draw-price-edit, .draw-style')) typing.blur();
        const now = performance.now();
        const double = e.button === 0 && now - lastDown.t < 450 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 8;
        lastDown = double || e.button !== 0 ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY };
        this.onDown(e);
        if (double && !nativeDouble) {
          ownDoubleAt = now;
          this.onDouble(e);
        }
      },
      true,
    );
    window.addEventListener('mousemove', (e) => this.onMove(e));
    window.addEventListener('keydown', (e) => e.key === 'Shift' && this.onShift(true));
    window.addEventListener('keyup', (e) => e.key === 'Shift' && this.onShift(false));
    // テキストにマウスを乗せている間は、描いた日付を出す
    el.addEventListener('mousemove', (e) => this.onHover(e));
    el.addEventListener('mouseleave', () => {
      this.setHover(null);
      this.setTradeHover(false);
      this.setRRHover(null);
    });
    window.addEventListener('mouseup', (e) => this.onUp(e));
    el.addEventListener('contextmenu', (e) => !inEditor(e) && this.onContext(e), true);
    el.addEventListener(
      'dblclick',
      (e) => {
        if (inEditor(e)) return;
        nativeDouble = true;
        if (performance.now() - ownDoubleAt < 800) return;
        this.onDouble(e);
      },
      true,
    );
  }

  /** マウスを乗せているテキスト（描いた日付を出す） */
  private hoverId: string | null = null;

  private setHover(id: string | null) {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.refresh();
  }

  /** 指定した取引のリスクリワードの上にマウスがあるか（札はそのときだけ出す。いつも出すと足に重なる） */
  private tradeHover = false;

  private setTradeHover(on: boolean) {
    if (on === this.tradeHover) return;
    this.tradeHover = on;
    this.requestUpdate();
  }

  /** マウスを乗せている、自分で置いたリスクリワード（札はそのときと選んでいるときだけ出す。2026-11-11） */
  private rrHoverId: string | null = null;

  private setRRHover(id: string | null) {
    if (id === this.rrHoverId) return;
    this.rrHoverId = id;
    this.requestUpdate();
  }

  /** px が乗っている、自分で置いたリスクリワード（上に描いたものを先に見る） */
  private rrAt(px: Px): string | null {
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      if (!isRR(d.kind)) continue;
      const pts = d.points.map((pt) => this.toPx(pt));
      if (pts.length < 3 || pts.some((p) => !p)) continue;
      const [a, b, c] = pts as Px[];
      const x0 = Math.min(a.x, b.x);
      const x1 = Math.max(a.x, b.x);
      if (px.x >= x0 - HIT && px.x <= x1 + HIT && px.y >= Math.min(a.y, b.y, c.y) - HIT && px.y <= Math.max(a.y, b.y, c.y) + HIT) return d.id;
      if (this.rrTagAt(d.id, px)) return d.id;
    }
    return null;
  }

  private onHover(e: MouseEvent) {
    const r = this.el.getBoundingClientRect();
    this.setRRHover(this.rrAt({ x: e.clientX - r.left, y: e.clientY - r.top }));
    const tb = this.tradeBox;
    if (tb) {
      const pts = tb.d.points.map((pt) => this.toPx(pt));
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      if (pts.every((p) => p)) {
        const [a, b, c] = pts as Px[];
        const x0 = Math.min(a.x, b.x);
        const x1 = Math.max(a.x, b.x, x0 + 40);
        this.setTradeHover(mx >= x0 - HIT && mx <= x1 + HIT && my >= Math.min(a.y, b.y, c.y) - HIT && my <= Math.max(a.y, b.y, c.y) + HIT);
      }
    }
    if (this.drag || this.placing || this.polyId || this.editingId) return this.setHover(null);
    const px = { x: e.clientX - r.left, y: e.clientY - r.top };
    // 開いている吹き出しは、本体・しっぽの周りを広めに見る（しっぽの細い線から少し外れただけでたたまないように）
    const open = this.hoverId ? this.drawings.find((x) => x.id === this.hoverId) : null;
    if (open && this.nearCallout(open, px)) return this.setHover(open.id);
    const hit = this.hitDrawing(px);
    const d = hit && this.drawings.find((x) => x.id === hit.id);
    const id = d && d.kind === 'text' ? d.id : null;
    // 吹き出しから外れたときは少し待ってからたたむ（印から本文へ動かす途中で閉じないように）
    if (!id && open?.callout) return this.closeLater();
    this.setHover(id);
  }

  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  private closeLater() {
    if (this.closeTimer) return;
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.setHover(null);
    }, CLOSE_DELAY);
  }

  /** 開いている吹き出しの本体・しっぽ・📌 の周りに px があるか */
  private nearCallout(d: Drawing, px: Px): boolean {
    if (d.kind !== 'text' || !d.callout) return false;
    const a = this.textAnchor(d);
    const box = this.textBoxes.get(d.id);
    const tip = d.points[1] ? this.toPx(d.points[1]) : null;
    if (!a || !box) return false;
    const pad = textPad(d);
    const [x0, y0, x1, y1] = [a.x - pad, a.y - pad, a.x + box.w + pad, a.y + box.h + pad];
    if (px.x >= x0 - OPEN_MARGIN && px.x <= x1 + PIN_DX + PIN_R && px.y >= y0 - OPEN_MARGIN && px.y <= y1 + OPEN_MARGIN) return true;
    if (!tip) return false;
    const base = calloutTail(x0, y0, x1, y1, tip);
    const from = base ? { x: (base[0].x + base[1].x) / 2, y: (base[0].y + base[1].y) / 2 } : { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    return distToSegment(px, from, tip) <= OPEN_TAIL;
  }

  /** 描いたリスクリワードの札の場所（ダブルクリックで数値を打つため）。k は点の番号 */
  private rrTags = new Map<string, { k: number; x: number; y: number; w: number; h: number }[]>();

  /** px が乗っている、その図形の札（後に描いたものが上） */
  private rrTagAt(id: string, px: Px) {
    return this.rrTags.get(id)?.findLast((r) => px.x >= r.x && px.x <= r.x + r.w && px.y >= r.y && px.y <= r.y + r.h) ?? null;
  }

  /** 知らせを出す（main.ts で決める） */
  onNotice: (msg: string) => void = () => {};

  /**
   * 図形の k 番目の点の価格を、打った数値で決める（ほかの点は動かさない。マグネットも効かない）。
   * 読めない・ロック中・建値の反対側なら、知らせを出して変えない
   */
  setPriceText(d: Drawing, k: number, text: string): boolean {
    const price = parsePrice(text, this.digits);
    const problem = d.locked ? LOCKED_NOTICE : price === null ? '価格を数字で入力してください' : priceProblem(d, k, price);
    if (problem || price === null) {
      this.onNotice(problem ?? '');
      return false;
    }
    if (d.points[k].p !== price) {
      d.points = d.points.map((pt, i) => (i === k ? { t: pt.t, p: price } : pt));
      this.onChange();
    }
    this.refresh();
    return true;
  }

  /** リスクリワードの札の所に、価格を打つ欄を出す。Enter で決まり、Esc か欄の外を押すとやめる */
  private editPrice(d: Drawing, at: { k: number; x: number; y: number; w: number; h: number }) {
    // ダブルクリックの 2 回目の押しで、つかんだままにしない
    this.drag = null;
    const box = document.createElement('input');
    box.type = 'text';
    box.inputMode = 'decimal';
    box.className = 'draw-text-edit draw-price-edit';
    box.value = d.points[at.k].p.toFixed(this.digits);
    box.title = `${priceFields(d.kind)[at.k].name}の価格（Enter で決定・Esc でやめる）`;
    this.el.append(box);
    box.style.left = `${Math.max(2, at.x + at.w - box.offsetWidth)}px`;
    box.style.top = `${at.y + at.h / 2 - box.offsetHeight / 2}px`;
    box.focus();
    box.select();
    box.addEventListener('keydown', (e) => {
      // ショートカット（Space で再生など）に渡さない
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.setPriceText(d, at.k, box.value)) box.blur();
        else box.select();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        box.blur();
      }
    });
    // ほかのアプリへ移っただけ（欄はまだ選ばれたまま）なら残す。消すと、戻って打った数字がショートカットになる
    box.addEventListener('blur', () => document.activeElement !== box && box.remove());
  }

  private onDouble(e: MouseEvent) {
    if (this.polyId) {
      this.finishPoly();
      return;
    }
    // ポリラインを終えるクリック（引いた線の上）は、その前の点のクリックと合わせてダブルクリックになることがある。
    // 終えた直後のダブルクリックでは、できた線のロックなどを切り替えない（2026-12-08）
    if (performance.now() - this.polyEndedAt < 800) return;
    // ⌘ + クリックで続けて選んでいるときは、ダブルクリックとみなさない（ロックなどが切り替わらないように）
    if (e.metaKey && !this.tool) return;
    const m = this.tool ? null : this.mouse(e);
    const hit = m && this.hitDrawing(m.px);
    const d = hit && this.drawings.find((x) => x.id === hit.id);
    if (d && (d.kind === 'fibo' || d.kind === 'fiboexp')) {
      e.stopPropagation();
      this.onEditLevels(d.kind);
    }
    // テキストはダブルクリックで打ち直す
    if (d && d.kind === 'text' && !d.locked) {
      e.stopPropagation();
      this.editText(d);
      return;
    }
    // チャネルはダブルクリックでレイ（右へ延ばす）を切り替える
    if (d && d.kind === 'channel') {
      e.stopPropagation();
      d.ray = !rayOn(d);
      this.onChange();
      this.refresh();
    }
    // リスクリワードの札は、その数値を打つ欄を開く（ロック中は下の「ロックを外す」。2026-12-25）
    const tag = d && m && isRR(d.kind) ? this.rrTagAt(d.id, m.px) : null;
    // 欄が開いたと思って打つと、数字がショートカット（時間足）になるので知らせる
    if (d?.locked && tag) this.onNotice('ロックを外しました。もう一度ダブルクリックすると数値を打てます');
    else if (d && tag) {
      e.stopPropagation();
      this.editPrice(d, tag);
      return;
    }
    // ダブルクリックが空いている図形（水平線・垂直線・トレンドライン・長方形・リスクリワード）は、ロックを切り替える（2026-11-10）
    if (d && LOCK_ON_DOUBLE.has(d.kind)) {
      e.stopPropagation();
      d.locked = !d.locked;
      this.onChange();
      this.refresh();
    }
  }

  // ---- ISeriesPrimitive ----
  attached(param: SeriesAttachedParameter<Time>) {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<SeriesType>;
    this.requestUpdate = param.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [{ renderer: () => this.renderer() }];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const views: ISeriesPrimitiveAxisView[] = [];
    for (const d of this.drawings) {
      if (d.kind !== 'hline' && d.id !== this.selectedId) continue;
      if (d.kind === 'vline') continue;
      for (const pt of d.kind === 'hline' ? d.points.slice(0, 1) : d.points) {
        const y = this.series?.priceToCoordinate(pt.p);
        if (y == null) continue;
        views.push({
          coordinate: () => y,
          text: () => pt.p.toFixed(this.digits),
          textColor: () => '#000',
          backColor: () => (d.alert && d.kind === 'hline' ? ALERT_COLOR : this.colorOf(d)),
          visible: () => true,
          tickVisible: () => true,
        });
      }
    }
    return views;
  }

  /**
   * 十字線が最後の足より右（まだ足の無い未来）にあるときの時刻（UTC）。ライブラリの十字線は足の無い所では時刻を出さないので、
   * 時間の目盛りに代わりに出す（何時間後かの見当をつけるため。時間足の長さで延ばした時刻）
   */
  futureCrosshair: number | null = null;

  setFutureCrosshair(t: number | null) {
    if (t === this.futureCrosshair) return;
    this.futureCrosshair = t;
    this.requestUpdate();
  }

  /** 時間の目盛りに出す札の時刻の書き方（十字線と同じ「2026.10.08 05:00」。表示の時刻帯は main が決める） */
  timeLabel: (utc: number) => string = (utc) => new Date(utc).toISOString().slice(0, 16).replace('T', ' ');

  /** 時間の目盛りの札: 垂直線はいつも、ほかの図形は選んでいるときだけ点の時刻を出す（価格の目盛りの札と同じ考え） */
  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const views: ISeriesPrimitiveAxisView[] = [];
    if (!this.chart) return views;
    const ts = this.chart.timeScale();
    for (const d of this.drawings) {
      if (d.kind !== 'vline' && d.id !== this.selectedId) continue;
      if (d.kind === 'hline' || d.kind === 'text') continue;
      for (const pt of d.kind === 'vline' || isRR(d.kind) ? d.points.slice(0, isRR(d.kind) ? 2 : 1) : d.points) {
        const x = this.mapper.toX(ts, pt.t);
        if (x == null) continue;
        views.push({
          coordinate: () => x,
          text: () => this.timeLabel(pt.t),
          textColor: () => '#000',
          backColor: () => this.colorOf(d),
          visible: () => true,
          tickVisible: () => true,
        });
      }
    }
    const fc = this.futureCrosshair;
    const fx = fc === null ? null : this.mapper.toX(ts, fc);
    if (fc !== null && fx != null)
      views.push({
        coordinate: () => fx,
        text: () => this.timeLabel(fc),
        textColor: () => '#fff',
        backColor: () => '#4c525e',
        visible: () => true,
        tickVisible: () => true,
      });
    return views;
  }

  // ---- 公開 API ----
  setDrawings(list: Drawing[]) {
    this.drawings = list;
    this.selectedId = null;
    this.refresh();
  }

  /** 次に描く図形の線の種類（「トレンドライン（点線）」のコマンドのとき dotted。無ければ実線） */
  toolStyle: LineKind | null = null;

  setTool(tool: DrawingKind | null, style: LineKind | null = null) {
    if (this.polyId) this.endPoly();
    this.tool = tool;
    this.toolStyle = tool ? style : null;
    this.placing = null;
    this.el.style.cursor = tool ? 'crosshair' : '';
    this.onToolChange(tool);
  }

  /** 描いている途中のポリラインを終える（Enter キー用）。途中でなければ false */
  finishPoly(): boolean {
    if (!this.polyId) return false;
    this.endPoly();
    this.setTool(null);
    return true;
  }

  /**
   * 仮の点と、ダブルクリックで重なった点を取り除いて確定する。2 点に満たなければ消す。
   * 確定した線は 1 本ずつ独立したトレンドラインにする（余計な 1 本だけを消せるように。2026-10-23）
   */
  private endPoly() {
    const d = this.drawings.find((x) => x.id === this.polyId);
    this.polyId = null;
    this.polyEndedAt = performance.now();
    if (!d) return;
    d.points.pop();
    const pts: Drawing['points'] = [];
    for (const pt of d.points) {
      const last = pts[pts.length - 1];
      const a = last && this.toPx(last);
      const b = this.toPx(pt);
      if (a && b && Math.hypot(a.x - b.x, a.y - b.y) < 3) continue;
      pts.push(pt);
    }
    const segments: Drawing[] = [];
    for (let k = 1; k < pts.length; k++) segments.push({ id: crypto.randomUUID(), kind: 'trend', points: [pts[k - 1], pts[k]], color: COLORS.trend, tf: d.tf, poly: d.id });
    const at = this.drawings.indexOf(d);
    this.drawings = [...this.drawings.slice(0, at), ...segments, ...this.drawings.slice(at + 1)];
    // 描き終えたら何も選ばない（最後の 1 本が選ばれたままだと気になるため。2026-10-26）
    this.selectedId = null;
    this.onChange();
    this.refresh();
  }

  /** ポリラインを描いている途中なら、最後に置いた点（＝最後の 1 本）を取り消す。点が無くなれば描くのをやめる */
  undoPolyPoint(): boolean {
    const d = this.drawings.find((x) => x.id === this.polyId);
    if (!d) return false;
    // 最後の点はマウスに付いてくる仮の点。その手前の、置いた点を消す
    d.points.splice(d.points.length - 2, 1);
    if (d.points.length < 2) {
      this.drawings = this.drawings.filter((x) => x !== d);
      this.polyId = null;
      this.setTool(null);
    }
    this.refresh();
    return true;
  }

  deleteSelected(): boolean {
    const ids = new Set(this.selectedAll().filter((d) => !d.locked).map((d) => d.id));
    if (!ids.size) return false;
    this.drawings = this.drawings.filter((d) => !ids.has(d.id));
    this.selectedId = null;
    this.onChange();
    this.refresh();
    return true;
  }

  /** ロックした図形と、価格のアラートは残す（アラートは全部のプロジェクトで共通。図形ではない） */
  clearAll() {
    this.drawings = this.drawings.filter((d) => d.locked || (d.kind === 'hline' && d.alert));
    this.selectedId = null;
    this.onChange();
    this.refresh();
  }

  refresh() {
    this.requestUpdate();
    this.onRefresh();
  }

  // ---- 座標変換 ----
  private toPx(pt: { t: number; p: number }): Px | null {
    if (!this.chart || !this.series) return null;
    const x = this.mapper.toX(this.chart.timeScale(), pt.t);
    const y = this.series.priceToCoordinate(pt.p);
    if (x === null || y === null) return null;
    return { x, y };
  }

  private mouse(e: MouseEvent): { px: Px; l: number; p: number } | null {
    if (!this.chart || !this.series) return null;
    const r = this.el.getBoundingClientRect();
    const px = { x: e.clientX - r.left, y: e.clientY - r.top };
    // 価格の目盛り・時間の目盛り・RCI などのサブウィンドウの上は対象外
    const paneHeight = this.chart.panes()[0]?.getHeight() ?? this.el.clientHeight - this.chart.timeScale().height();
    if (px.x > this.chart.timeScale().width() || px.y > paneHeight) return null;
    const l = this.chart.timeScale().coordinateToLogical(px.x);
    const p = this.series.coordinateToPrice(px.y);
    if (l === null || p === null) return null;
    return { px, l, p };
  }

  /** 開いている吹き出しの 📌 の真ん中（描いたときに置く。押すといつも開く・たたむを切り替える） */
  private pins = new Map<string, Px>();

  /** px にある 📌 の吹き出し */
  private pinAt(px: Px): Drawing | null {
    for (const [id, c] of this.pins) if (Math.hypot(px.x - c.x, px.y - c.y) <= PIN_R) return this.drawings.find((d) => d.id === id) ?? null;
    return null;
  }

  /** テキストの大きさ（描いたときに測る。つかむ判定に使う） */
  private textBoxes = new Map<string, { w: number; h: number }>();
  /** フィボの水準の数値の四角（描いたときに測る。水準の線ではなく、この数値でつかむ） */
  private fiboLabels = new Map<string, { x1: number; y1: number; x2: number; y2: number }[]>();
  /** 打ち直しているテキスト */
  private editingId: string | null = null;

  /** 吹き出しをたたんで印だけ出すか（📌 で開いたままにしたもの・選んでいるもの・マウスを乗せているもの・打っているものは開く） */
  private collapsed(d: Drawing): boolean {
    return this.relative(d) && !d.pinned && d.id !== this.selectedId && d.id !== this.hoverId && d.id !== this.editingId;
  }

  /** たたんだ吹き出しの印の真ん中（しっぽの先から本体の方へ少しずらす） */
  private markOf(d: Drawing, tip: Px): Px {
    const o = d.offset ?? { x: 0, y: -1 };
    const len = Math.hypot(o.x, o.y) || 1;
    return { x: tip.x + (o.x / len) * MARK_GAP, y: tip.y + (o.y / len) * MARK_GAP };
  }

  /** 吹き出しで、本体の位置をしっぽの先からの距離で持つか */
  private relative(d: Drawing): boolean {
    return d.kind === 'text' && !!d.callout && !!d.points[1];
  }

  /**
   * テキストの左上の位置（px）。吹き出しはしっぽの先 + 距離。距離をまだ持っていなければ（以前の吹き出し）、
   * 今の見た目から決めて覚える
   */
  textAnchor(d: Drawing): Px | null {
    if (!this.relative(d)) {
      const a = this.toPx(d.points[0]);
      return a && this.avoidCandles(d, a);
    }
    const tip = this.toPx(d.points[1]);
    if (!tip) return null;
    if (!d.offset) {
      const a = this.toPx(d.points[0]);
      if (!a) return null;
      d.offset = { x: a.x - tip.x, y: a.y - tip.y };
    }
    return this.avoidCandles(d, { x: tip.x + d.offset.x, y: tip.y + d.offset.y });
  }

  /**
   * 書いた時間足より長い時間足で、テキスト（吹き出しの本体）がローソク足にかぶるときは、かぶる足の高値の上へよける
   * （下位足で書いたメモが上位足で足を隠すのが嫌だった。2026-11-26。トレード済みの印と同じ考え）。
   * かぶらなければそのまま。動かしている・打っている間はよけない（つかんだ所から動かせるように）
   */
  private avoidCandles(d: Drawing, a: Px): Px {
    const tfMin = TIMEFRAMES as Record<string, number>;
    const placed = d.tf ? tfMin[d.tf] : undefined;
    const now = tfMin[this.tf];
    if (!placed || !now || now <= placed || this.drag?.id === d.id || this.editingId === d.id || !this.chart || !this.series) return a;
    const box = this.textBoxes.get(d.id);
    if (!box) return a;
    const pad = textPad(d);
    const ts = this.chart.timeScale();
    const l1 = ts.coordinateToLogical(a.x - pad);
    const l2 = ts.coordinateToLogical(a.x + box.w + pad);
    if (l1 === null || l2 === null) return a;
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = Math.floor(l1); i <= Math.ceil(l2); i++) {
      const b = this.series.dataByIndex(i) as { high?: number; low?: number } | null;
      if (b?.high == null || b.low == null) continue;
      hi = Math.max(hi, b.high);
      lo = Math.min(lo, b.low);
    }
    if (!Number.isFinite(hi)) return a;
    const yHi = this.series.priceToCoordinate(hi);
    const yLo = this.series.priceToCoordinate(lo);
    if (yHi === null || yLo === null) return a;
    if (a.y + box.h + pad < yHi || a.y - pad > yLo) return a;
    return { x: a.x, y: yHi - box.h - pad - 6 };
  }

  /** テキストの左上を (x, y) px に置く。吹き出しはしっぽの先からの距離を変える（1 つ目の点も今の時間足に合わせておく） */
  private setTextAnchor(d: Drawing, x: number, y: number) {
    if (!this.chart || !this.series) return;
    const l = this.chart.timeScale().coordinateToLogical(x);
    const p = this.series.coordinateToPrice(y);
    if (l !== null && p !== null) d.points[0] = { t: this.mapper.toTime(l), p };
    const tip = this.relative(d) ? this.toPx(d.points[1]) : null;
    if (tip) d.offset = { x: x - tip.x, y: y - tip.y };
  }

  /** 吹き出しをふつうの文字に戻すとき、今の見た目の位置を 1 つ目の点にする */
  syncTextPoint(d: Drawing) {
    const a = this.textAnchor(d);
    if (a) this.setTextAnchor(d, a.x, a.y);
  }

  /** テキストの文字の大きさ（px） */
  textSizeOf(d: Drawing): number {
    return d.fontSize ?? textSize(this.lineWidthOf(d));
  }

  /**
   * テキストのつまみの位置（0〜3: 左上・右上・右下・左下、4〜7: 上・右・下・左の辺の真ん中。
   * 吹き出しなら 8: しっぽの先）
   */
  private textHandles(d: Drawing, a: Px, tip?: Px | null): Px[] {
    const box = this.textBoxes.get(d.id);
    if (!box) return [];
    const pad = textPad(d);
    const x0 = a.x - pad;
    const y0 = a.y - pad;
    const x1 = a.x + box.w + pad;
    const y1 = a.y + box.h + pad;
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    return [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: mx, y: y0 },
      { x: x1, y: my },
      { x: mx, y: y1 },
      { x: x0, y: my },
      ...(d.callout && tip ? [tip] : []),
    ];
  }

  /** 吹き出しにしたとき、しっぽの先が無ければ、吹き出しの左下の少し下に置く */
  ensureTail(d: Drawing) {
    if (d.points[1] || !this.chart || !this.series) return;
    const at = this.textAnchor(d);
    // まだ描いていなければ（打ち終えた直後）、1 行分の大きさとみなす
    const box = this.textBoxes.get(d.id) ?? { w: 60, h: Math.round(this.textSizeOf(d) * 1.3) };
    if (!at) return;
    const l = this.chart.timeScale().coordinateToLogical(at.x + Math.min(30, box.w / 3));
    const p = this.series.coordinateToPrice(at.y + box.h + CALLOUT_PAD + 45);
    if (l !== null && p !== null) d.points[1] = { t: this.mapper.toTime(l), p };
    // 本体はしっぽの先からの距離で持つ
    const tip = this.toPx(d.points[1]);
    if (tip) d.offset = { x: at.x - tip.x, y: at.y - tip.y };
  }

  /** テキストのつまみを動かす。4 隅は反対の角を止めて拡大・縮小、辺は幅・高さだけ（左・上の辺は左上の点も動く） */
  private dragTextHandle(d: Drawing, handle: number, s: NonNullable<NonNullable<typeof this.drag>['text']>, mouse: Px) {
    const toPoint = (x: number, y: number) => this.setTextAnchor(d, x, y);
    if (handle === 8) {
      // しっぽの先（マグネットを入れていれば足に吸い付く）
      const l = this.chart!.timeScale().coordinateToLogical(mouse.x);
      const p = this.series!.coordinateToPrice(mouse.y);
      if (l === null || p === null) return;
      const m = this.snap({ px: mouse, l, p });
      d.points[1] = { t: this.mapper.toTime(m.l), p: m.p };
      // 本体は画面の同じ所に残す（しっぽの先からの距離を覚え直す）
      const tip = this.toPx(d.points[1]);
      if (tip) d.offset = { x: s.x - tip.x, y: s.y - tip.y };
      return;
    }
    const minW = 20;
    const lh = Math.round(s.size * 1.3);
    if (handle <= 3) {
      // 反対の角（つかんだ角の向かい）は止めたまま
      const right = handle === 1 || handle === 2;
      const bottom = handle === 2 || handle === 3;
      const fx = right ? s.x : s.x + s.w;
      const fy = bottom ? s.y : s.y + s.h;
      const k = Math.max(Math.abs(mouse.x - fx) / Math.max(1, s.w), Math.abs(mouse.y - fy) / Math.max(1, s.h));
      const scale = Math.max(8 / s.size, Math.min(96 / s.size, k));
      d.fontSize = Math.round(s.size * scale * 10) / 10;
      if (s.boxW !== undefined) d.boxW = s.boxW * scale;
      if (s.boxH !== undefined) d.boxH = s.boxH * scale;
      const w = s.w * scale;
      const h = s.h * scale;
      toPoint(right ? fx : fx - w, bottom ? fy : fy - h);
      return;
    }
    if (handle === 5) d.boxW = Math.max(minW, mouse.x - s.x);
    if (handle === 6) d.boxH = Math.max(lh, mouse.y - s.y);
    if (handle === 7) {
      const x = Math.min(mouse.x, s.x + s.w - minW);
      d.boxW = s.x + s.w - x;
      toPoint(x, s.y);
    }
    if (handle === 4) {
      const y = Math.min(mouse.y, s.y + s.h - lh);
      d.boxH = s.y + s.h - y;
      toPoint(s.x, y);
    }
  }

  /**
   * テキストを打つ欄を、その図形の所に出す。Enter で決まり、Shift+Enter で改行、Esc でやめる
   * （日本語の変換中の Enter では決めない）。空のまま決めたら図形を消す
   */
  editText(d: Drawing) {
    const at = this.textAnchor(d);
    if (!at) return;
    this.editingId = d.id;
    const size = this.textSizeOf(d);
    const ta = document.createElement('textarea');
    ta.className = 'draw-text-edit';
    ta.value = d.text ?? '';
    ta.style.left = `${at.x - 3}px`;
    ta.style.top = `${at.y - 3}px`;
    ta.style.fontSize = `${size}px`;
    // 幅は描いた枠に合わせる（幅を決めていればその幅で折り返す）。高さは中身に合わせて伸ばす
    const box = this.textBoxes.get(d.id);
    ta.style.width = `${(d.boxW ?? Math.max(180, (box?.w ?? 0) + size)) + textPad(d) * 2}px`;
    ta.style.whiteSpace = d.boxW ? 'pre-wrap' : 'pre';
    const fit = () => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.max(ta.scrollHeight, d.boxH ?? 0) + 2}px`;
    };
    ta.style.color = this.colorOf(d);
    if (d.callout) {
      // 吹き出しは、描いたときと同じ塗り・文字の色・縁の間で打つ
      const fill = d.custom ?? CALLOUT_FILL;
      ta.style.background = fill;
      ta.style.color = isLight(fill) ? '#111' : '#fff';
      ta.style.padding = `${CALLOUT_PAD - 1}px`;
      ta.style.borderRadius = `${CALLOUT_RADIUS}px`;
      ta.style.left = `${at.x - CALLOUT_PAD}px`;
      ta.style.top = `${at.y - CALLOUT_PAD}px`;
    }
    ta.placeholder = '文字を入力（Enter で決定）';
    this.el.append(ta);
    fit();
    this.refresh();
    ta.focus();
    ta.select();
    let finished = false;
    const done = (ok: boolean) => {
      if (finished) return;
      finished = true;
      const v = ta.value.replace(/\s+$/, '');
      ta.remove();
      this.editingId = null;
      if (ok) d.text = v;
      if (!d.text) this.drawings = this.drawings.filter((x) => x !== d);
      else if (d.callout) this.ensureTail(d);
      this.selectedId = null;
      // 打ち終えた吹き出しは、マウスを動かして離れるまで開いておく（すぐたたむと打った文字が見えない）
      this.hoverId = d.text ? d.id : null;
      this.onChange();
      this.refresh();
    };
    ta.addEventListener('keydown', (e) => {
      // ショートカット（Space で再生など）に渡さない
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        done(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      }
    });
    ta.addEventListener('input', fit);
    ta.addEventListener('blur', () => done(true));
    ta.addEventListener('mousedown', (e) => e.stopPropagation());
  }

  /**
   * 口座履歴・MT4 履歴の行のダブルクリックで指定した取引を、リスクリワードの形で見せる（記録の建値・S/L・T/P と、実際の決済）。
   * 図形とは別（保存しない・つかめない）。S/L・T/P が無い取引は、その側を塗らない
   */
  tradeBox: TradeBox | null = null;

  setTradeBox(t: { side: 'buy' | 'sell'; entry: number; sl: number | null; tp: number | null; open: number; close: number; closePrice: number | null } | null) {
    this.tradeBox = t && {
      d: {
        id: 'trade-box',
        kind: t.side === 'buy' ? 'rrbuy' : 'rrsell',
        points: [
          { t: t.open, p: t.entry },
          { t: Math.max(t.close, t.open), p: t.tp ?? t.entry },
          { t: t.open, p: t.sl ?? t.entry },
        ],
        color: COLORS.rrbuy,
      },
      hasTp: t.tp !== null,
      hasSl: t.sl !== null,
      close: t.closePrice === null ? undefined : { t: t.close, p: t.closePrice },
    };
    this.requestUpdate();
  }

  /** 1 pip の値幅（リスクリワードの pips に使う。チャートが銘柄ごとに決める） */
  pip = 0.01;

  /**
   * リスクリワード（TradingView のロング・ショートポジションと同じ考え）。エントリーから利確までを緑、損切までを赤で塗り、
   * 利確・損切の価格と pips、リスクリワード比を札で出す。始まりの足より後の足が利確か損切に届いていれば、届いた所まで濃く塗って結果を出す
   * （同じ足で両方に届いたら、約定と同じく陽線は安値が先・陰線は高値が先とみなす）。まだ届いていなければ、最後の足での損益を出す
   */
  private drawRR(ctx: CanvasRenderingContext2D, d: Drawing, pts: Px[], sel: boolean, h: number, trade?: TradeBox) {
    this.rrTags.delete(d.id);
    if (!this.series || !this.chart) return;
    const [a, b, c] = pts;
    const buy = d.kind === 'rrbuy';
    const [entry, tp, sl] = [d.points[0].p, d.points[1].p, d.points[2].p];
    const hasTp = trade?.hasTp ?? true;
    const hasSl = trade?.hasSl ?? true;
    const x0 = Math.min(a.x, b.x);
    // 同じ足のうちに決済した取引も、札が読めるだけの幅にする
    const x1 = Math.max(a.x, b.x, x0 + (trade ? 40 : 0));
    const zone = (rgb: string, alpha: number, xa: number, xb: number, ya: number, yb: number) => {
      ctx.fillStyle = `rgba(${rgb}, ${alpha})`;
      ctx.fillRect(xa, Math.min(ya, yb), xb - xa, Math.abs(yb - ya));
    };
    ctx.setLineDash([]);
    // 行のダブルクリックで指定した取引は、もっと薄く（取引の間の足がよく見えるように）
    const base = trade ? 0.09 : 0.1;
    zone(RR_PROFIT, base, x0, x1, a.y, b.y);
    zone(RR_LOSS, base, x0, x1, a.y, c.y);
    // 結果: 始まりの足の次の足から、終わりの足まで（チャートにある足 = 今の時刻まで）
    const i0 = Math.floor(this.mapper.toLogical(d.points[0].t)) + 1;
    const i1 = Math.floor(this.mapper.toLogical(Math.max(d.points[0].t, d.points[1].t)));
    let result: { win: boolean; i: number } | null = null;
    let lastClose: number | null = null;
    let lastI = i0 - 1;
    // 実際の取引は、記録の決済をそのまま結果にする（足から計算しない。手で決済した取引もあるため）
    for (let i = trade?.close ? i1 + 1 : i0; i <= i1; i++) {
      const bar = this.series.dataByIndex(i) as { open?: number; high?: number; low?: number; close?: number } | null;
      if (!bar || bar.high === undefined || bar.low === undefined || bar.open === undefined || bar.close === undefined) break;
      const hitTp = buy ? bar.high >= tp : bar.low <= tp;
      const hitSl = buy ? bar.low <= sl : bar.high >= sl;
      lastClose = bar.close;
      lastI = i;
      if (hitTp && hitSl) {
        // 陽線は安値が先（買いなら損切が先）、陰線は高値が先
        const lowFirst = bar.close >= bar.open;
        result = { win: buy ? !lowFirst : lowFirst, i };
        break;
      }
      if (hitTp || hitSl) {
        result = { win: hitTp, i };
        break;
      }
    }
    const ts = this.chart.timeScale();
    const xOf = (i: number) => ts.logicalToCoordinate(i as never) ?? x1;
    const closed = trade?.close;
    const closeY = closed ? this.series.priceToCoordinate(closed.p) : null;
    const closePips = closed ? (buy ? closed.p - entry : entry - closed.p) / this.pip : 0;
    if (closed && closeY !== null) {
      // 実際の決済: 建値から決済へ点線を引く（濃く塗ると、損切で終わった取引は四角がまるごと赤くなり足が見えにくい）
      const xc = this.mapper.toX(ts, closed.t) ?? x1;
      ctx.strokeStyle = `rgb(${closePips >= 0 ? RR_PROFIT : RR_LOSS})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(xc, closeY);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (result) {
      // 届いた足まで濃く塗り、エントリーから届いた所へ点線を引く
      const xr = Math.min(x1, xOf(result.i));
      if (result.win) zone(RR_PROFIT, 0.2, x0, xr, a.y, b.y);
      else zone(RR_LOSS, 0.2, x0, xr, a.y, c.y);
      ctx.strokeStyle = `rgb(${result.win ? RR_PROFIT : RR_LOSS})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(xr, result.win ? b.y : c.y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (lastClose !== null) {
      const yc = this.series.priceToCoordinate(lastClose);
      if (yc !== null) {
        const up = buy ? lastClose >= entry : lastClose <= entry;
        zone(up ? RR_PROFIT : RR_LOSS, 0.2, x0, Math.min(x1, xOf(lastI)), a.y, yc);
      }
    }
    // エントリーの線と枠
    ctx.lineWidth = sel ? 2 : 1;
    ctx.strokeStyle = '#9aa4b2';
    ctx.beginPath();
    ctx.moveTo(x0, a.y);
    ctx.lineTo(x1, a.y);
    ctx.stroke();
    ctx.lineWidth = 1;
    for (const [rgb, y, on] of [
      [RR_PROFIT, b.y, hasTp],
      [RR_LOSS, c.y, hasSl],
    ] as const) {
      if (!on) continue;
      ctx.strokeStyle = `rgba(${rgb}, 0.6)`;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    }
    // 札
    const pips = (v: number) => (v / this.pip).toFixed(1);
    const reward = Math.abs(tp - entry);
    const risk = Math.abs(entry - sl);
    const rr = risk > 0 ? reward / risk : 0;
    ctx.font = '600 11px system-ui, sans-serif';
    // 札は右端（足に重ならないように。四角の右端の内側に右をそろえる）
    const tag = (text: string, x: number, y: number, bg: string, k?: number) => {
      const tw = ctx.measureText(text).width;
      const bw = tw + 12;
      const bx = Math.max(2, x - bw - 4);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(bx, y - 9, bw, 18, 3);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 6, y);
      if (k !== undefined) this.rrTags.set(d.id, [...(this.rrTags.get(d.id) ?? []), { k, x: bx, y: y - 9, w: bw, h: 18 }]);
    };
    const fmt = (p: number) => p.toFixed(this.digits);
    if (trade) {
      // 指定した取引の札は、四角の上にマウスを乗せたときだけ
      if (!this.tradeHover) return;
      // 指定した取引: 札は四角の外（利確の線の外側・損切の線の外側）に、左端をそろえて出す。取引の間の足は利確と損切の間にあるので、
      // その外は空いている（中や右端に出すと足に重なった）。建値と結果の札は利確の札のさらに外
      // 外に場所が無ければ（チャートの上端・下端に近い）、内側に出す
      const outside = (y: number, k: number) => {
        const dir = y < a.y ? -1 : 1;
        const room = dir < 0 ? y : h - y;
        const span = 14 + 20 * (hasTp && y === b.y ? 1 : k) + 10;
        return y + (room >= span ? dir : -dir) * (14 + 20 * k);
      };
      // 線が画面の外（上端より上・下端より下）でも、札は画面の中に収める（上は凡例・帯の下から）。n はその側に並べる札の数、k は内側から何番目か
      const left = (text: string, y: number, bg: string, n = 1, k = 0) => {
        const tw = ctx.measureText(text).width;
        const top = 40 + 20 * (n - 1 - k);
        const bottom = h - 12 - 20 * (n - 1 - k);
        tag(text, x0 + tw + 16, Math.max(top, Math.min(bottom, y)), bg);
      };
      const tpY = hasTp ? b.y : a.y + (buy ? -1 : 1);
      const n = hasTp ? 2 : 1;
      if (hasTp) left(`利確 ${fmt(tp)}  +${pips(reward)} pips`, outside(b.y, 0), `rgba(${RR_PROFIT}, 0.8)`, n, 0);
      if (hasSl) left(`損切 ${fmt(sl)}  -${pips(risk)} pips`, outside(c.y, 0), `rgba(${RR_LOSS}, 0.8)`);
      let info = `${buy ? '買い' : '売り'} ${fmt(entry)}${hasTp && hasSl ? `  RR ${rr.toFixed(2)}` : ''}`;
      if (closed) info += `  → 決済 ${closePips >= 0 ? '+' : ''}${closePips.toFixed(1)} pips`;
      const bg = closed ? `rgba(${closePips >= 0 ? RR_PROFIT : RR_LOSS}, 0.8)` : 'rgba(76, 82, 94, 0.9)';
      left(info, outside(tpY, hasTp ? 1 : 0), bg, n, n - 1);
      return;
    }
    // 自分で置いたものも、札はマウスを乗せているときと選んでいるときだけ（いつも出すと足に重なる。2026-11-11）
    if (!sel && this.rrHoverId !== d.id) return;
    const mx = x1;
    const out = (y: number, away: number) => y + (away < y ? -14 : 14);
    if (hasTp) tag(`利確 ${fmt(tp)}  +${pips(reward)} pips`, mx, out(b.y, a.y), `rgba(${RR_PROFIT}, 0.85)`, 1);
    if (hasSl) tag(`損切 ${fmt(sl)}  -${pips(risk)} pips`, mx, out(c.y, a.y), `rgba(${RR_LOSS}, 0.85)`, 2);
    let mid = `${buy ? '買い' : '売り'} ${fmt(entry)}${hasTp && hasSl ? `  RR ${rr.toFixed(2)}` : ''}`;
    if (closed) mid += `  → 決済 ${closePips >= 0 ? '+' : ''}${closePips.toFixed(1)} pips`;
    else if (result) mid += result.win ? '  → 利確' : '  → 損切';
    else if (lastClose !== null) {
      const now = (buy ? lastClose - entry : entry - lastClose) / this.pip;
      mid += `  今 ${now >= 0 ? '+' : ''}${now.toFixed(1)} pips`;
    }
    const midBg = closed ? `rgba(${closePips >= 0 ? RR_PROFIT : RR_LOSS}, 0.85)` : result ? `rgba(${result.win ? RR_PROFIT : RR_LOSS}, 0.85)` : 'rgba(76, 82, 94, 0.9)';
    tag(mid, mx, a.y, midBg, 0);
  }

  /** マグネット（ツールバーの 🧲）。点を置く・動かすとき、近くの足の始値・高値・安値・終値に吸い付ける */
  magnet = false;
  /** Shift を押している間は、マグネットを一時的に切る（離すとまた吸い付く） */
  private magnetOff = false;
  /** 最後のマウスの位置。Shift を押した・離したとき、マウスを動かさなくてもすぐ置き直すため */
  private lastMove: MouseEvent | null = null;

  /** 図形を置いている・動かしている途中に Shift を押した・離した */
  private onShift(shiftKey: boolean) {
    if (!this.magnet || shiftKey === this.magnetOff || !this.lastMove || !(this.drag || this.placing || this.polyId)) return;
    const { clientX, clientY } = this.lastMove;
    this.onMove(new MouseEvent('mousemove', { clientX, clientY, shiftKey }));
  }

  /**
   * マウスの近く（左右・上下とも MAGNET px 以内）にある足の始値・高値・安値・終値のうち、一番近いものに吸い付けた位置。
   * 吸い付いたら時刻もその足にそろえる。マグネットが切れているか、近くに無ければそのまま。
   * マウスの真下の 1 本だけを見ると、水平線のように横の位置を気にせず置くときに吸い付かないため、左右の足も見る
   */
  private snap(m: { px: Px; l: number; p: number }): { px: Px; l: number; p: number } {
    if (!this.magnet || this.magnetOff || !this.series || !this.chart) return m;
    const spacing = this.chart.timeScale().options().barSpacing;
    const reach = Math.max(0, Math.ceil(MAGNET / Math.max(1, spacing)));
    const center = Math.round(m.l);
    let best: { l: number; p: number; d: number } | null = null;
    for (let i = center - reach; i <= center + reach; i++) {
      const bar = this.series.dataByIndex(i) as { open?: number; high?: number; low?: number; close?: number } | null;
      if (!bar || bar.open === undefined) continue;
      const dx = Math.abs(i - m.l) * spacing;
      if (dx > MAGNET + spacing / 2) continue;
      for (const v of [bar.open, bar.high, bar.low, bar.close]) {
        if (v === undefined) continue;
        const y = this.series.priceToCoordinate(v);
        if (y === null) continue;
        const dy = Math.abs(y - m.px.y);
        if (dy > MAGNET) continue;
        // 縦の近さを優先する（横に少しずれていても、価格が近い方に吸い付く）
        const d = dy * 2 + dx;
        if (!best || d < best.d) best = { l: i, p: v, d };
      }
    }
    return best ? { px: m.px, l: best.l, p: best.p } : m;
  }

  private onFiboLabel(id: string, px: Px): boolean {
    return (this.fiboLabels.get(id) ?? []).some((r) => px.x >= r.x1 - 2 && px.x <= r.x2 + 2 && px.y >= r.y1 - 2 && px.y <= r.y2 + 2);
  }

  private hitDrawing(px: Px): { id: string; handle: number } | null {
    const w = this.chart?.timeScale().width() ?? 0;
    for (let k = this.drawings.length - 1; k >= 0; k--) {
      const d = this.drawings[k];
      const pts = d.points.map((pt) => this.toPx(pt));
      if (pts.some((p) => !p)) continue;
      const b = pts[1] as Px;
      // 吹き出しの本体は、しっぽの先からの距離で置く
      const a = (d.kind === 'text' ? this.textAnchor(d) : null) ?? (pts[0] as Px);
      // テキストの 8 つのつまみ: 0〜3 は 4 隅（左上・右上・右下・左下。拡大・縮小）、4〜7 は辺（上・右・下・左。幅・高さ）
      if (d.id === this.selectedId && d.kind === 'text' && !d.locked) {
        const hs = this.textHandles(d, a, b);
        for (let h = 0; h < hs.length; h++) if (Math.hypot(px.x - hs[h].x, px.y - hs[h].y) <= HIT) return { id: d.id, handle: h };
      }
      if (d.id === this.selectedId && !onePoint(d.kind)) {
        const hs = handlesOf(d.kind, pts as Px[]);
        for (let h = 0; h < hs.length; h++) if (Math.hypot(px.x - hs[h].x, px.y - hs[h].y) <= HIT) return { id: d.id, handle: h };
      }
      let hit = false;
      switch (d.kind) {
        case 'hline':
          // アラートの線は右端の短い点線の上だけ
          hit = Math.abs(px.y - a.y) <= HIT && (!d.alert || px.x >= w - ALERT_LEN - HIT);
          break;
        case 'vline':
          hit = Math.abs(px.x - a.x) <= HIT;
          break;
        case 'stamp': {
          const { mark, r: sr } = this.stampPos(d, a);
          const r = sr + 3;
          hit = Math.abs(px.x - mark.x) <= r && Math.abs(px.y - mark.y) <= r;
          break;
        }
        case 'text': {
          // たたんだ吹き出しは印の上だけ
          if (this.collapsed(d) && b) {
            const m = this.markOf(d, b);
            // 印の周りと、しっぽの先から印までの細い線の上（小さくてねらいにくいので広めに）
            hit = Math.hypot(px.x - m.x, px.y - m.y) <= MARK_R + 6 || distToSegment(px, b, m) <= HIT;
            break;
          }
          // 📌 の上も吹き出しの一部（マウスを 📌 へ動かしてもたたまない）
          const pin = this.pins.get(d.id);
          if (pin && Math.hypot(px.x - pin.x, px.y - pin.y) <= PIN_R) {
            hit = true;
            break;
          }
          // 文字の四角（描いたときに測った大きさ）の中
          const box = this.textBoxes.get(d.id);
          const pad = textPad(d) + 2;
          hit = !!box && px.x >= a.x - pad && px.x <= a.x + box.w + pad && px.y >= a.y - pad && px.y <= a.y + box.h + pad;
          // 吹き出しはしっぽの上でもつかめる
          if (!hit && box && d.callout && b) {
            const q = textPad(d);
            const base = calloutTail(a.x - q, a.y - q, a.x + box.w + q, a.y + box.h + q, b);
            if (base) hit = distToSegment(px, { x: (base[0].x + base[1].x) / 2, y: (base[0].y + base[1].y) / 2 }, b) <= HIT + 2;
          }
          break;
        }
        case 'trend':
          hit = distToSegment(px, a, rayOn(d) ? rayEnd(a, b, w) : b) <= HIT;
          break;
        case 'poly':
          for (let q = 1; q < pts.length; q++) if (distToSegment(px, pts[q - 1]!, pts[q]!) <= HIT) hit = true;
          break;
        case 'channel': {
          const dy = channelOffset(a, b, pts[2]);
          const end = rayOn(d) ? rayEnd(a, b, w) : b;
          hit = [0, dy / 2, dy].some((o) => distToSegment(px, { x: a.x, y: a.y + o }, { x: end.x, y: end.y + o }) <= HIT);
          break;
        }
        case 'rect': {
          const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
          const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
          // 枠の線の上だけ（中をクリックしても選ばない。中にある足やほかの線を触れるように）
          const inX = px.x >= x1 - HIT && px.x <= x2 + HIT;
          const inY = px.y >= y1 - HIT && px.y <= y2 + HIT;
          hit = (inY && (Math.abs(px.x - x1) <= HIT || Math.abs(px.x - x2) <= HIT)) || (inX && (Math.abs(px.y - y1) <= HIT || Math.abs(px.y - y2) <= HIT));
          break;
        }
        case 'rrbuy':
        case 'rrsell': {
          // 利益側・損失側の四角の中ならどこでもつかめる（TradingView と同じ）
          const c = pts[2] as Px;
          const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
          const [y1, y2] = [Math.min(b.y, c.y), Math.max(b.y, c.y)];
          // 幅の狭い四角では札が左へはみ出すので、札の上でもつかめる
          hit = (px.x >= x1 - HIT && px.x <= x2 + HIT && px.y >= y1 - HIT && px.y <= y2 + HIT) || this.rrTagAt(d.id, px) !== null;
          break;
        }
        case 'fibo': {
          // A→B の線か、水準の数値でつかむ（水準の線の上ではつかまない。線の近くの足や図形を触れるように）
          hit = distToSegment(px, a, b) <= HIT || this.onFiboLabel(d.id, px);
          break;
        }
        case 'fiboexp': {
          // 描いている途中（C を置く前に Esc など）は C = B とみなす
          const c = pts[2] ?? b;
          hit = distToSegment(px, a, b) <= HIT || distToSegment(px, b, c) <= HIT || this.onFiboLabel(d.id, px);
          break;
        }
      }
      if (hit) return { id: d.id, handle: -1 };
    }
    return null;
  }

  // ---- マウス操作 ----
  private onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    this.magnetOff = e.shiftKey;
    const m = this.mouse(e);
    if (!m) return;

    if (this.placing) {
      // クリック 2 回で描く場合の 2 点目
      this.placing = null;
      this.finishCreate();
      e.stopPropagation();
      return;
    }

    // 新しい点はマグネットで吸い付ける（もうある図形をつかむときは吸い付けない）
    const sm = this.snap(m);
    if (this.tool === 'poly') {
      const pt = { t: this.mapper.toTime(sm.l), p: sm.p };
      const d = this.drawings.find((x) => x.id === this.polyId);
      // 描いている途中のポリラインの、もう引いた線（か点）をクリックしたら終わる（最後の仮の線は除く）
      if (d) {
        const fixed = d.points.slice(0, -1).map((pt) => this.toPx(pt));
        const onLine = fixed.some((q, i) => q && (Math.hypot(m.px.x - q.x, m.px.y - q.y) <= HIT || (i > 0 && fixed[i - 1] && distToSegment(m.px, fixed[i - 1]!, q) <= HIT)));
        if (onLine) {
          this.finishPoly();
          e.stopPropagation();
          e.preventDefault();
          this.refresh();
          return;
        }
      }
      if (d) {
        // 仮の点をここに固定して、次の仮の点を足す
        d.points[d.points.length - 1] = pt;
        d.points.push({ ...pt });
      } else {
        const nd: Drawing = { id: crypto.randomUUID(), kind: 'poly', points: [pt, { ...pt }], color: COLORS.poly, tf: this.tf };
        this.drawings.push(nd);
        this.selectedId = nd.id;
        this.polyId = nd.id;
      }
      e.stopPropagation();
      e.preventDefault();
      this.refresh();
      return;
    }

    if (this.tool && isRR(this.tool) && this.series) {
      // リスクリワードは 1 回のクリックで置く（損切は 40px、利確はその 2 倍。横は 40 本。あとでつまみで変える）。
      // マグネットは効かせない（足の高値・安値に吸い付くと、置きたい所に置けない）
      const sm = m;
      const y = this.series.priceToCoordinate(sm.p);
      const dir = this.tool === 'rrbuy' ? 1 : -1;
      const sl = y === null ? null : this.series.coordinateToPrice(y + dir * RR_PLACE_RISK_PX);
      const tp = y === null ? null : this.series.coordinateToPrice(y - dir * 2 * RR_PLACE_RISK_PX);
      if (sl === null || tp === null) return;
      const start = this.mapper.toTime(sm.l);
      const d: Drawing = {
        id: crypto.randomUUID(),
        kind: this.tool,
        points: [
          { t: start, p: sm.p },
          { t: this.mapper.toTime(sm.l + RR_PLACE_BARS), p: tp },
          { t: start, p: sl },
        ],
        color: COLORS[this.tool],
        tf: this.tf,
        created: Date.now(),
      };
      this.drawings.push(d);
      this.selectedId = d.id;
      e.stopPropagation();
      e.preventDefault();
      this.finishCreate();
      return;
    }

    if (this.tool) {
      const d: Drawing = {
        id: crypto.randomUUID(),
        kind: this.tool,
        points: onePoint(this.tool) ? [{ t: this.mapper.toTime(sm.l), p: sm.p }] : [0, 1].map(() => ({ t: this.mapper.toTime(sm.l), p: sm.p })),
        color: COLORS[this.tool],
        tf: this.tf,
        created: Date.now(),
        // テキストは初めから吹き出し（右上の欄の 💬 でふつうの文字にできる）
        ...(this.tool === 'text' ? { callout: true } : {}),
        ...(this.toolStyle ? { style: this.toolStyle } : {}),
      };
      this.drawings.push(d);
      this.selectedId = d.id;
      // 水平線・垂直線は押している間マウスに付いてきて、離した所に置く。ほかは 2 点目（B）を動かす
      const handle = onePoint(d.kind) ? 0 : 1;
      this.drag = { id: d.id, handle, start: { l: m.l, p: m.p }, orig: d.points.map(() => ({ l: m.l, p: m.p })), moved: false, creating: true };
      e.stopPropagation();
      e.preventDefault();
      this.refresh();
      return;
    }

    // 吹き出しの右上の 📌: いつも開いておく・ふだんはたたむを切り替える（選んだり動かしたりはしない）
    const pinned = this.pinAt(m.px);
    if (pinned) {
      pinned.pinned = !pinned.pinned;
      e.stopPropagation();
      e.preventDefault();
      this.onChange();
      this.refresh();
      return;
    }

    const hit = this.hitDrawing(m.px);
    const before = this.selectedId;
    const beforeAll = this.selectedAll().map((x) => x.id);
    // ⌘ を押しながら何も無い所を押しても、選んだものは外さない（ねらいが外れたときに選び直しにならないように）
    if (!hit && e.metaKey) return;
    const wasMulti = this.also.size > 0;
    this.selectedId = hit?.id ?? null;
    let d = hit ? this.drawings.find((x) => x.id === hit.id)! : null;
    // ⌘ を押しながら図形をつかんでドラッグすると、コピーを作って動かす（MT4 の Ctrl + ドラッグと同じ。2026-11-26）。
    // つまみではなく図形そのものをつかんだときだけ。ロックした図形もコピーはできる（コピーはロックしない）
    let copyOf: string | undefined;
    if (hit && d && (hit.handle === -1 || d.locked) && e.metaKey) {
      const c: Drawing = { ...structuredClone(d), id: crypto.randomUUID(), created: Date.now() };
      delete c.locked;
      // コピーは元のポリラインの仲間にしない
      delete c.poly;
      copyOf = d.id;
      this.drawings.push(c);
      this.selectedId = c.id;
      d = c;
    }
    // ロックした図形は選ぶだけ（動かさない。ドラッグはチャートを動かす）
    if (hit && d && !d.locked) {
      const at = d.kind === 'text' ? this.textAnchor(d) : null;
      const box = at && this.textBoxes.get(d.id);
      this.drag = {
        id: d.id,
        handle: copyOf ? -1 : hit.handle,
        start: { l: m.l, p: m.p },
        orig: d.points.map((pt) => ({ l: this.mapper.toLogical(pt.t), p: pt.p })),
        moved: false,
        creating: false,
        copyOf,
        ...(e.metaKey ? { toggle: { id: hit.id, before: beforeAll } } : {}),
        ...(at && box ? { text: { x: at.x, y: at.y, w: box.w, h: box.h, size: this.textSizeOf(d), boxW: d.boxW, boxH: d.boxH, mx: m.px.x, my: m.px.y } } : {}),
      };
      e.stopPropagation();
      e.preventDefault();
    }
    if (before !== this.selectedId || wasMulti) this.refresh();
  }

  private onMove(e: MouseEvent) {
    this.lastMove = e;
    this.magnetOff = e.shiftKey;
    const id = this.drag?.id ?? this.placing ?? this.polyId;
    if (!id) return;
    // テキストのつまみは、ローソク足の欄の外（RCI の欄など）まで引っぱっても動かし続ける
    const td = this.drag?.text ? this.drawings.find((x) => x.id === id) : null;
    if (td && this.drag?.text && (this.drag.handle >= 0 || this.relative(td))) {
      const r = this.el.getBoundingClientRect();
      const mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
      const s = this.drag.text;
      if (Math.hypot(mouse.x - s.mx, mouse.y - s.my) > 0) this.drag.moved = true;
      // 吹き出しの本体をつかんで動かすときは、本体だけ動かす（しっぽの先は指した足のまま）
      if (this.drag.handle < 0) this.setTextAnchor(td, s.x + mouse.x - s.mx, s.y + mouse.y - s.my);
      else this.dragTextHandle(td, this.drag.handle, s, mouse);
      this.refresh();
      return;
    }
    const m = this.mouse(e);
    if (!m) return;
    const d = this.drawings.find((x) => x.id === id);
    if (!d) return;
    // 点を置く・つまみを動かすときはマグネットで吸い付ける（図形をまるごと動かすときは吸い付けない）
    const sm = this.snap(m);
    if (!this.drag && this.polyId) {
      d.points[d.points.length - 1] = { t: this.mapper.toTime(sm.l), p: sm.p };
      this.refresh();
      return;
    }
    if (this.placing) {
      d.points[d.points.length - 1] = { t: this.mapper.toTime(sm.l), p: sm.p };
      this.refresh();
      return;
    }
    const drag = this.drag!;
    const dl = m.l - drag.start.l;
    const dp = m.p - drag.start.p;
    if (Math.abs(dl) > 0 || Math.abs(dp) > 0) drag.moved = true;
    d.points = drag.orig.map((o, k) => {
      // 水平線・垂直線は点が 1 つなので、つかんで動かすときもマグネットで吸い付ける
      if (drag.handle === -1 && onePoint(d.kind) && d.kind !== 'text' && this.magnet && sm !== m) return { t: this.mapper.toTime(sm.l), p: sm.p };
      if (drag.handle === -1) return { t: this.mapper.toTime(o.l + dl), p: o.p + dp };
      // リスクリワード: 0 = エントリー（価格と始まりの時刻。損切の点も同じ時刻）、1 = 利確の価格、2 = 損切の価格、3 = 終わりの時刻。
      // マグネットは効かせない
      if (isRR(d.kind)) {
        const keep = { t: this.mapper.toTime(o.l), p: o.p };
        if (drag.handle === 0) return k === 1 ? keep : { t: this.mapper.toTime(m.l), p: k === 0 ? m.p : o.p };
        if (drag.handle === 3) return k === 1 ? { t: this.mapper.toTime(m.l), p: o.p } : keep;
        return k === drag.handle ? { t: keep.t, p: m.p } : keep;
      }
      // 長方形の残りの 2 隅: 2 = (A の時刻, B の価格)、3 = (B の時刻, A の価格)
      if (d.kind === 'rect' && drag.handle >= 2) {
        const timeOf = drag.handle === 2 ? 0 : 1;
        return { t: this.mapper.toTime(k === timeOf ? sm.l : o.l), p: k === timeOf ? o.p : sm.p };
      }
      if (k === drag.handle) return { t: this.mapper.toTime(sm.l), p: sm.p };
      return { t: this.mapper.toTime(o.l), p: o.p };
    });
    this.refresh();
  }

  private onUp(e: MouseEvent) {
    if (!this.drag) return;
    this.onMove(e);
    const drag = this.drag;
    this.drag = null;
    if (drag.creating) {
      const d = this.drawings.find((x) => x.id === drag.id);
      if (d && onePoint(d.kind)) {
        this.finishCreate();
        return;
      }
      if (!drag.moved) {
        // ドラッグせずに離した → もう 1 回クリックした所を 2 点目にする
        this.placing = drag.id;
        return;
      }
      this.finishCreate();
      return;
    }
    if (drag.copyOf && !drag.moved) {
      // ⌘ を押してクリックしただけ（動かしていない）なら、重なったコピーは作らない
      // 図形の配列はほかのチャートと同じものなので、その場で外す
      const k = this.drawings.findIndex((x) => x.id === drag.id);
      if (k >= 0) this.drawings.splice(k, 1);
    }
    // ⌘ + クリック（動かしていない）: 選ぶ・外すを切り替える
    if (drag.toggle && !drag.moved) {
      this.toggleSelect(drag.toggle.id, drag.toggle.before);
      return;
    }
    if (drag.moved) this.onChange();
  }

  private finishCreate() {
    const d = this.drawings.find((x) => x.id === this.selectedId);
    if (d?.kind === 'channel' && d.points.length === 2 && this.series) {
      // 平行線は、とりあえず基準線の 40px 下に置く（描いている間に見せていた所。後からドラッグで動かす）
      const y = this.series.priceToCoordinate(d.points[0].p);
      const p = y === null ? null : this.series.coordinateToPrice(y + CHANNEL_PREVIEW_DY);
      d.points.push({ t: d.points[0].t, p: p ?? d.points[0].p });
    }
    if (d?.kind === 'text') {
      // 置いたら、その場で文字を打つ
      this.setTool(null);
      this.refresh();
      this.editText(d);
      return;
    }
    if (d?.kind === 'fiboexp' && d.points.length === 2) {
      // A・B を置いたら、C はマウスに付いてきて、次のクリックで決まる
      d.points.push({ ...d.points[1] });
      this.placing = d.id;
      this.refresh();
      return;
    }
    this.setTool(null);
    this.onChange();
    this.refresh();
  }

  private onContext(e: MouseEvent) {
    const m = this.mouse(e);
    if (!m) return;
    const hit = this.hitDrawing(m.px);
    if (!hit) {
      // 何も無い所の右クリック: その価格にアラート・水平線を置くメニュー（main.ts）。図形を描いている途中は出さない
      if (this.tool || this.drag) return;
      e.preventDefault();
      e.stopPropagation();
      this.onEmptyContext(e, { t: this.mapper.toTime(m.l), p: m.p });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // Shift + 右クリックは、つながった線をまとめて消す（つながっていなければその図形だけ）。ロックしていても消す
    // （ロックは間違って動かさないため。Shift を押して消すのは消したいとき。2026-12-08）
    if (e.shiftKey) {
      const lines = connectedLines(this.drawings, hit.id);
      this.deleteLines(lines.length > 1 ? lines : this.drawings.filter((d) => d.id === hit.id));
      return;
    }
    this.selectedId = hit.id;
    this.deleteSelected();
  }

  /** つながった線をまとめて消す（Shift + 右クリック。ロックした線も消す。⌘Z で戻せる） */
  private deleteLines(lines: Drawing[]) {
    const ids = new Set(lines.map((d) => d.id));
    if (!ids.size) return;
    this.drawings = this.drawings.filter((d) => !ids.has(d.id));
    this.selectedId = null;
    this.onChange();
    this.refresh();
    if (ids.size > 1) this.onDeleteLines(ids.size);
  }

  /** つながった線をまとめて消したとき（消した本数） */
  onDeleteLines: (n: number) => void = () => {};

  /** 何も無い所を右クリックしたとき（その所の時刻と価格） */
  onEmptyContext: (e: MouseEvent, pt: { t: number; p: number }) => void = () => {};

  /**
   * トレード済みの印を出す所。置いた時間足とそれより短い時間足では置いた所そのもの。
   * 長い時間足では、その時刻を含む足の高値（置いた価格の方が上ならその価格）の上に印を出し、置いた価格に点を残す
   * （MT4 でも、下位足で付けた印が上位足でローソク足にかぶって見づらかった。2026-11-26）
   */
  private stampPos(d: Drawing, a: Px): { mark: Px; dot: Px | null; r: number } {
    const full = stampRadius(this.lineWidthOf(d));
    const tfMin = TIMEFRAMES as Record<string, number>;
    const placed = d.stampTf ? tfMin[d.stampTf] : undefined;
    const now = tfMin[this.tf];
    if (!placed || !now || now <= placed || !this.chart || !this.series) return { mark: a, dot: null, r: full };
    const ts = this.chart.timeScale();
    const i = Math.floor(this.mapper.toLogical(d.points[0].t));
    const x = ts.logicalToCoordinate(i as Logical);
    if (x === null) return { mark: a, dot: null, r: full };
    // 上位足では小さくし（足が細いので、大きいままだと両隣の足にもかぶった）、印の幅にかかる足の一番高い高値の上に出す
    const r = 7;
    const l1 = ts.coordinateToLogical(x - r - 2);
    const l2 = ts.coordinateToLogical(x + r + 2);
    let hi = -Infinity;
    for (let k = Math.floor(l1 ?? i); k <= Math.ceil(l2 ?? i); k++) {
      const b = this.series.dataByIndex(k) as { high?: number } | null;
      if (b?.high != null) hi = Math.max(hi, b.high);
    }
    const hy = Number.isFinite(hi) ? this.series.priceToCoordinate(hi) : null;
    if (hy === null) return { mark: a, dot: null, r: full };
    return { mark: { x, y: Math.min(hy, a.y) - r - 6 }, dot: { x, y: a.y }, r };
  }

  /** トレード済みの印を置く（右クリックのメニューから）。時間足の色ではなく、いつも赤（欄の色で変えられる） */
  addStamp(pt: { t: number; p: number }) {
    const d: Drawing = { id: crypto.randomUUID(), kind: 'stamp', points: [pt], color: COLORS.stamp, stampTf: this.tf, created: Date.now() };
    this.drawings.push(d);
    this.onChange();
    this.refresh();
  }

  /** 水平線を置く（右クリックのメニューから）。alert ならアラートの線 */
  addHline(pt: { t: number; p: number }, alert: boolean) {
    const d: Drawing = { id: crypto.randomUUID(), kind: 'hline', points: [pt], color: COLORS.hline, tf: this.tf, created: Date.now(), ...(alert ? { alert: true } : {}) };
    this.drawings.push(d);
    this.onChange();
    this.refresh();
  }

  // ---- 描画 ----
  private renderer(): IPrimitivePaneRenderer {
    return {
      draw: (target) => {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          for (const d of this.drawings) {
            const pts = d.points.map((pt) => this.toPx(pt));
            if (pts.some((p) => !p)) continue;
            this.drawOne(ctx, d, pts as Px[], mediaSize.width, mediaSize.height);
          }
          // 行のダブルクリックで指定した取引のリスクリワード（保存しない。つかめない）
          const tb = this.tradeBox;
          if (tb) {
            const pts = tb.d.points.map((pt) => this.toPx(pt));
            if (!pts.some((p) => !p)) {
              ctx.save();
              this.drawRR(ctx, tb.d, pts as Px[], false, mediaSize.height, tb);
              ctx.restore();
            }
          }
        });
      },
    };
  }

  private drawOne(ctx: CanvasRenderingContext2D, d: Drawing, pts: Px[], w: number, h: number) {
    const sel = d.id === this.selectedId || this.also.has(d.id);
    ctx.save();
    const color = this.colorOf(d);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    // 太さは図形ごと（決めていなければ種類ごと。初期値 2。1 だと薄く暗く見えることがある）。選んでいるときは 1 太くする
    const width = this.lineWidthOf(d);
    ctx.lineWidth = sel ? width + 1 : width;
    // 線の種類（実線・点線・破線）。フィボの A→B の補助線とチャネルの中央線は、これとは別にいつも細かい点線
    const dash = lineDash(d.style, width);
    ctx.setLineDash(dash);
    ctx.font = '11px system-ui, sans-serif';
    const b = pts[1];
    // 吹き出しの本体は、しっぽの先からの距離で置く（時間足を変えても形が変わらない）
    const a = (d.kind === 'text' ? this.textAnchor(d) : null) ?? pts[0];
    // フィボの水準の数値は、線の右端（価格の目盛りの手前）に、線のすぐ上に書く
    const labels: { x1: number; y1: number; x2: number; y2: number }[] = [];
    if (d.kind === 'fibo' || d.kind === 'fiboexp') this.fiboLabels.set(d.id, labels);
    const rightLabel = (text: string, y: number) => {
      const tw = ctx.measureText(text).width;
      ctx.fillText(text, w - tw - 6, y - 3);
      labels.push({ x1: w - tw - 6, y1: y - 14, x2: w - 6, y2: y - 1 });
    };
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    switch (d.kind) {
      case 'hline':
        // アラートの線は、右端の短い白い点線だけ（MT4 と同じく、ふつうの水平線と見分けられ邪魔にならないように）
        if (d.alert) {
          ctx.strokeStyle = ALERT_COLOR;
          ctx.setLineDash([2, 3]);
          line(w - ALERT_LEN, a.y, w, a.y);
          break;
        }
        line(0, a.y, w, a.y);
        break;
      case 'vline':
        line(a.x, 0, a.x, h);
        break;
      case 'stamp': {
        // トレード済みの印（☑。角の丸い四角にチェック）。一度トレードした所に、もう一度ねらわないように置く（2026-11-26）
        // 置いた時間足より長い時間足では、ローソク足にかぶらないよう、印を小さくしてその辺りの足の高値の上へよけ、
        // 置いた価格には小さな点を残して細い点線で結ぶ
        const { mark, dot, r } = this.stampPos(d, a);
        ctx.setLineDash([]);
        if (dot) {
          ctx.save();
          ctx.globalAlpha = 0.8;
          ctx.beginPath();
          ctx.arc(dot.x, dot.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.5;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          line(dot.x, dot.y - 3, mark.x, mark.y + r);
          ctx.restore();
        }
        const c = mark;
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = dot ? (sel ? 2 : 1.5) : sel ? 3 : 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.roundRect(c.x - r, c.y - r, r * 2, r * 2, r * 0.3);
        ctx.save();
        ctx.globalAlpha = 0.2;
        ctx.fill();
        ctx.restore();
        ctx.stroke();
        ctx.beginPath();
        ctx.lineWidth = Math.max(dot ? 1.8 : 2.5, r * 0.22);
        ctx.moveTo(c.x - r * 0.5, c.y + r * 0.02);
        ctx.lineTo(c.x - r * 0.12, c.y + r * 0.42);
        ctx.lineTo(c.x + r * 0.55, c.y - r * 0.45);
        ctx.stroke();
        break;
      }
      case 'text': {
        this.pins.delete(d.id);
        // 打っている間は、打つ欄の方に出す
        if (this.editingId === d.id) break;
        // たたんだ吹き出しは、しっぽの先の近くに小さな印だけ（先から印へ細い線）
        if (this.collapsed(d) && b) {
          const m = this.markOf(d, b);
          const fill = d.custom ?? CALLOUT_FILL;
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = fill;
          ctx.lineWidth = 1.5;
          line(b.x, b.y, m.x - ((m.x - b.x) / MARK_GAP) * MARK_R, m.y - ((m.y - b.y) / MARK_GAP) * MARK_R);
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(m.x - MARK_R, m.y - MARK_R + 1, MARK_R * 2, MARK_R * 2 - 2, 4);
          ctx.fill();
          // 吹き出しの中の 3 つの点
          ctx.fillStyle = isLight(fill) ? '#333' : '#fff';
          for (const dx of [-4, 0, 4]) {
            ctx.beginPath();
            ctx.arc(m.x + dx, m.y, 1.3, 0, Math.PI * 2);
            ctx.fill();
          }
          break;
        }
        const size = this.textSizeOf(d);
        ctx.font = `${size}px system-ui, -apple-system, 'Hiragino Sans', sans-serif`;
        ctx.textBaseline = 'top';
        const lines = wrapText(ctx, d.text ?? '', d.boxW);
        const lh = Math.round(size * 1.3);
        const tw = Math.max(0, ...lines.map((t) => ctx.measureText(t).width));
        // 枠の大きさ: 幅・高さを決めていればそれ（文字が多ければ高さは文字に合わせて伸びる）
        const bw = d.boxW ?? tw;
        const bh = Math.max(d.boxH ?? 0, lines.length * lh);
        this.textBoxes.set(d.id, { w: bw, h: bh });
        const pad = textPad(d);
        if (d.callout) {
          // 吹き出し: 角の丸い四角としっぽを塗り、文字は塗りが明るければ黒・暗ければ白
          const fill = d.custom ?? CALLOUT_FILL;
          const [x0, y0, x1, y1] = [a.x - pad, a.y - pad, a.x + bw + pad, a.y + bh + pad];
          ctx.setLineDash([]);
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(x0, y0, x1 - x0, y1 - y0, CALLOUT_RADIUS);
          ctx.fill();
          const base = b ? calloutTail(x0, y0, x1, y1, b) : null;
          if (base && b) {
            ctx.beginPath();
            ctx.moveTo(base[0].x, base[0].y);
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(base[1].x, base[1].y);
            ctx.closePath();
            ctx.fill();
          }
          // 右上の 📌: いつも開いているものははっきり、マウスを乗せて開いているときはうっすら（押すと切り替える）
          const pin = { x: x1 + PIN_DX, y: y0 + PIN_DY };
          this.pins.set(d.id, pin);
          ctx.save();
          ctx.globalAlpha = d.pinned ? 0.95 : 0.5;
          ctx.font = '13px system-ui, -apple-system, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('📌', pin.x, pin.y);
          ctx.restore();
          ctx.fillStyle = isLight(fill) ? '#111' : '#fff';
        }
        lines.forEach((t, i) => ctx.fillText(t, a.x, a.y + i * lh));
        // マウスを乗せている間は、描いた日付を枠の右下のすぐ外にうっすら出す
        if (this.hoverId === d.id && d.created) {
          const c = new Date(d.created);
          const day = `${c.getFullYear()}.${String(c.getMonth() + 1).padStart(2, '0')}.${String(c.getDate()).padStart(2, '0')}`;
          ctx.save();
          ctx.font = '10px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = '#8b949e';
          ctx.globalAlpha = 0.8;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'top';
          ctx.fillText(day, a.x + bw + pad, a.y + bh + pad + 3);
          ctx.restore();
        }
        if (sel) {
          ctx.strokeStyle = d.callout ? '#4493f8' : color;
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(a.x - pad, a.y - pad, bw + pad * 2, bh + pad * 2);
          ctx.setLineDash([]);
          if (!d.locked) {
            ctx.fillStyle = '#fff';
            for (const q of this.textHandles(d, a, b)) {
              ctx.fillRect(q.x - 3, q.y - 3, 6, 6);
              ctx.strokeRect(q.x - 3, q.y - 3, 6, 6);
            }
          }
        }
        break;
      }
      case 'trend': {
        const end = rayOn(d) ? rayEnd(a, b, w) : b;
        line(a.x, a.y, end.x, end.y);
        break;
      }
      case 'poly':
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        break;
      case 'channel': {
        // 描いている途中（C がまだ無い）も、描き終えたときと同じ形で見せる
        const dy = channelOffset(a, b, pts[2]);
        // レイを外していれば B まで（右へ延ばさない）
        const end = rayOn(d) ? rayEnd(a, b, w) : b;
        ctx.globalAlpha = 0.08;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(end.x, end.y);
        ctx.lineTo(end.x, end.y + dy);
        ctx.lineTo(a.x, a.y + dy);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
        line(a.x, a.y, end.x, end.y);
        line(a.x, a.y + dy, end.x, end.y + dy);
        // 中央線（2 本のちょうど真ん中。点線）
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        line(a.x, a.y + dy / 2, end.x, end.y + dy / 2);
        ctx.restore();
        break;
      }
      case 'rect': {
        ctx.globalAlpha = 0.15;
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.globalAlpha = 1;
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        break;
      }
      case 'rrbuy':
      case 'rrsell':
        this.drawRR(ctx, d, pts, sel, h);
        break;
      case 'fibo': {
        ctx.setLineDash([4, 3]);
        line(a.x, a.y, b.x, b.y);
        ctx.setLineDash(dash);
        const x0 = Math.min(a.x, b.x);
        for (const lv of this.levelsOf('fibo')) {
          const y = b.y + (a.y - b.y) * lv;
          const price = d.points[1].p + (d.points[0].p - d.points[1].p) * lv;
          line(x0, y, w, y);
          rightLabel(`${(lv * 100).toFixed(1)}  ${price.toFixed(this.digits)}`, y);
        }
        break;
      }
      case 'fiboexp': {
        const c = pts[2] ?? b;
        const [pa, pb] = [d.points[0].p, d.points[1].p];
        const pc = d.points[2]?.p ?? pb;
        ctx.setLineDash([4, 3]);
        line(a.x, a.y, b.x, b.y);
        line(b.x, b.y, c.x, c.y);
        ctx.setLineDash(dash);
        for (const lv of this.levelsOf('fiboexp')) {
          const y = c.y + (b.y - a.y) * lv;
          line(c.x, y, w, y);
          rightLabel(`FE ${(lv * 100).toFixed(1)}  ${fiboExpPrice(pa, pb, pc, lv).toFixed(this.digits)}`, y);
        }
        break;
      }
    }
    // 水平線・垂直線も、選んでいて動かせるときは白いつまみを出す（トレンドラインと同じく、ロックしていなければ出る）。
    // 置いた点ではなく、水平線は一番右・垂直線は一番下に固定する（2026-11-10）
    if (sel && !d.locked && (d.kind === 'hline' || d.kind === 'vline')) {
      const p = d.kind === 'hline' ? { x: w - HANDLE - 2, y: a.y } : { x: a.x, y: h - HANDLE - 2 };
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      ctx.fillStyle = '#fff';
      ctx.fillRect(p.x - HANDLE, p.y - HANDLE, HANDLE * 2, HANDLE * 2);
      ctx.strokeRect(p.x - HANDLE, p.y - HANDLE, HANDLE * 2, HANDLE * 2);
    }
    // ロックした図形には、つまみを出さない（動かせないので）
    if (sel && !onePoint(d.kind) && !d.locked) {
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      for (const p of handlesOf(d.kind, pts)) {
        ctx.fillRect(p.x - HANDLE, p.y - HANDLE, HANDLE * 2, HANDLE * 2);
        ctx.strokeRect(p.x - HANDLE, p.y - HANDLE, HANDLE * 2, HANDLE * 2);
      }
    }
    ctx.restore();
  }
}
