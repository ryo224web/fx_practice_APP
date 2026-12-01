// MT4（TitanFX）の 1 分足を、共有フォルダ（Dropbox）から自動で取り込む（開発サーバーに組み込む）。
// Windows 機の MT4 で scripts/mt4/R_ExportBarsHistory.mq4（EA）を動かすと、1 時間ごと（終わった 1 時間までの分）
//   <dir>/USDJPY/USDJPY_2026.10.csv 銘柄のフォルダに、サーバー時刻の月ごと（time,open,high,low,close,volume。時刻はサーバー時刻）
//   <dir>/_status.csv               MT4 のサーバー時刻と GMT の差など
// が書き換わる（月ごとのファイルは 1 日 1 回で昨日まで、今日の分は 1 時間ごとに USDJPY_2026.10.30.csv。
// 小さいので Dropbox の負担が軽い。それより前の月のファイルはそのまま残る。2026-10-30）。
// EA は 1 秒ごとに今の価格と直近の 1 分足を、Dropbox を通さず直接ここへ送る（startTickReceiver。ライブ用）。
// 送れない間は、1 分ごとに直近 2 時間の 1 分足だけを <dir>/USDJPY/USDJPY_live.csv に書く。
// 月・日のファイルは最初の足〜最後の足の範囲を、直近のファイルと直接届いた足はその足の範囲を、届いたものどおりに置き換える。
// 抜けの修復（EA 1.14 から。2026-11-17）: EA は 10 分ごとに、直近 7 日の「1 時間ごとの足の数」を送ってくる（C の行）。
// ここで取り込み済みの数と比べ、MT4 の方が多い時間を返事で頼み（G の行。requests）、EA は次の送りでその時間の足を送る（F の行）。
// T580・MT4・Mac が止まっていた間や、日をまたいだ所の抜けが、手を動かさなくても埋まる。
// 途中に足を入れたときは status.fills に残し、開いたままの FP がその月を読み直す。
// ここではフォルダを 15 秒ごとに見て、変わったファイルを
//   public/data/<銘柄>/titan/<YYYY-MM>.bin   （UTC の月ごと。形式は Dukascopy と同じ。Ask は無し = 0）
// に入れ、manifest.json の titan に範囲を書く。共有フォルダから消えたファイルも、取り込んだ分は残る。
// チャートは、TitanFX の足がある期間は TitanFX、その前（後）は Dukascopy を使う（src/data/store.ts）。
// フォルダは環境変数 FXP_BARS_DIR で変えられる。

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';
import { DEFAULT_SERVER_RULE, serverOffsetMinutes, serverToUtc } from '../src/core/time.ts';
import { normalizeSymbol } from '../src/mt4/history.ts';
import { mt5Accounts, mt5File } from './mt5History.ts';
import { line, notifyAll } from './line.ts';
import { AlertBook, alertsFile } from './priceAlerts.ts';
import { RciSource } from './rciAlerts.ts';
import { DEFAULT_PROJECT_DIR } from './projectStore.ts';

/** MT4 のデータフォルダは Dropbox の MT4 にある（MSI・T580 で共有）。EA はその MQL4\\Files\\fxp_bars に書く */
export const DEFAULT_BARS_DIR = '/Users/ryo/Library/CloudStorage/Dropbox/MT4/MQL4/Files/fxp_bars';

/** 銘柄と価格の小数桁数（scripts/import-csv.mjs と同じ） */
export const SYMBOL_DIGITS: Record<string, number> = {
  usdjpy: 3,
  eurusd: 5,
  gbpusd: 5,
  audusd: 5,
  usdchf: 5,
  usdcad: 5,
  nzdusd: 5,
  eurjpy: 3,
  gbpjpy: 3,
  xauusd: 3,
  btcusd: 2,
  jp225: 1,
};

const FIELDS = 9;
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** 1 回の返事で頼む時間の数（銘柄ごと・全部）。残りは次の回（10 分後）に頼む */
const ASK_PER_SYMBOL = 48;
const ASK_TOTAL = 200;
const rule = DEFAULT_SERVER_RULE;

export interface RawBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * "USDJPY.a_2026.10.csv" → { symbol: 'usdjpy', start, end }（そのファイルが受け持つ期間。サーバー時刻の月の初め〜次の月の初め、
 * UTC 形式のミリ秒）。日ごとの "USDJPY_2026.10.22.csv" も読む
 */
export function parseBarFileName(name: string): { symbol: string; start: number; end: number } | null {
  const m = /^(.+)_(\d{4})\.(\d{2})(?:\.(\d{2}))?\.csv$/i.exec(name);
  if (!m) return null;
  const symbol = normalizeSymbol(m[1]).toLowerCase();
  if (!(symbol in SYMBOL_DIGITS)) return null;
  const [y, mo] = [Number(m[2]), Number(m[3]) - 1];
  if (m[4]) {
    const start = Date.UTC(y, mo, Number(m[4]));
    return { symbol, start, end: start + DAY };
  }
  return { symbol, start: Date.UTC(y, mo, 1), end: Date.UTC(y, mo + 1, 1) };
}

/** "USDJPY_live.csv" → 'usdjpy'（直近の 1 分足だけのファイル。期間は中の足で決まる） */
export function parseLiveFileName(name: string): string | null {
  const m = /^(.+)_live\.csv$/i.exec(name);
  if (!m) return null;
  const symbol = normalizeSymbol(m[1]).toLowerCase();
  return symbol in SYMBOL_DIGITS ? symbol : null;
}

/** CSV を読む。時刻はサーバー時刻のまま（UTC 形式のミリ秒）。読めない行は飛ばす */
export function parseBarCsv(text: string): RawBar[] {
  const out: RawBar[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}),([\d.]+),([\d.]+),([\d.]+),([\d.]+)/.exec(line);
    if (!m) continue;
    const [o, h, l, c] = [m[6], m[7], m[8], m[9]].map(Number);
    if (!(h >= l && o > 0)) continue;
    out.push({ t: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), o, h, l, c });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** サーバー時刻の期間を UTC の範囲にする（[from, to)） */
export function rangeUtc(start: number, end: number): [number, number] {
  return [serverToUtc(start, rule), serverToUtc(end, rule)];
}

export function encodeBars(bars: readonly RawBar[], digits: number): Uint8Array {
  const scale = 10 ** digits;
  const out = new Int32Array(bars.length * FIELDS);
  bars.forEach((b, i) => {
    const o = i * FIELDS;
    out[o] = Math.round(b.t / 60_000);
    out[o + 1] = Math.round(b.o * scale);
    out[o + 2] = Math.round(b.h * scale);
    out[o + 3] = Math.round(b.l * scale);
    out[o + 4] = Math.round(b.c * scale);
    // Ask は無い（0）。固定スプレッドで Ask = Bid + スプレッド にする
  });
  return new Uint8Array(out.buffer);
}

export function decodeBars(buf: Uint8Array, digits: number): RawBar[] {
  const v = new Int32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  const scale = 10 ** digits;
  const out: RawBar[] = [];
  for (let o = 0; o + FIELDS <= v.length; o += FIELDS) out.push({ t: v[o] * 60_000, o: v[o + 1] / scale, h: v[o + 2] / scale, l: v[o + 3] / scale, c: v[o + 4] / scale });
  return out;
}

const monthKey = (t: number) => new Date(t).toISOString().slice(0, 7);

/**
 * 取り込み済みの足（UTC の時刻順）に、ファイルの足を入れる。
 * そのファイルの期間にあった足は捨てて、ファイルの足に置き換える（MT4 が足を直したときも、ファイルどおりになる）
 */
export function mergeFiles(existing: readonly RawBar[], files: { range: [number, number]; bars: RawBar[] }[]): RawBar[] {
  const inChanged = (t: number) => files.some(({ range: [a, b] }) => t >= a && t < b);
  const out = existing.filter((b) => !inChanged(b.t));
  for (const d of files) for (const b of d.bars) if (b.t >= d.range[0] && b.t < d.range[1]) out.push(b);
  out.sort((a, b) => a.t - b.t);
  // 同じ時刻が 2 本あれば後の方（念のため）
  return out.filter((b, i) => i + 1 >= out.length || out[i + 1].t !== b.t);
}

/** 1 分ずつ続いている足ごとに分ける（時刻順の足） */
export function runsOf(bars: readonly RawBar[]): RawBar[][] {
  const out: RawBar[][] = [];
  for (const b of bars) {
    const run = out[out.length - 1];
    if (run && b.t - run[run.length - 1].t === 60_000) run.push(b);
    else out.push([b]);
  }
  return out;
}

/** 直接届いた今の価格（銘柄ごと。時刻は UTC） */
export interface LiveTick {
  /** Mac が受け取った時刻 */
  at: number;
  /** 最後の価格の時刻 */
  time: number;
  bid: number;
  ask: number;
  /** できかけの 1 分足 */
  bar: RawBar | null;
  /** 終わった 1 分足（古い順） */
  done: RawBar[];
  /** 抜けを埋めるために頼んで届いた足（F の行。古い順） */
  fill: RawBar[];
}

/**
 * EA が送る本文を読む（時刻はサーバー時刻の秒）
 *   Q,<銘柄>,<時刻>,<Bid>,<Ask>
 *   B,<銘柄>,<足の時刻>,<始値>,<高値>,<安値>,<終値>   直近 3 本。最後の 1 本はできかけ
 *   F,<銘柄>,<足の時刻>,<始値>,<高値>,<安値>,<終値>   頼んだ時間の終わった足（抜けを埋める）
 *   C,<銘柄>,<時の初め>,<本数>                         MT4 が持っている 1 時間ごとの足の数（requests で読む）
 */
export function parseTickBody(text: string, at: number): Map<string, LiveTick> {
  const out = new Map<string, LiveTick>();
  const get = (raw: string) => {
    const symbol = normalizeSymbol(raw).toLowerCase();
    if (!(symbol in SYMBOL_DIGITS)) return null;
    if (!out.has(symbol)) out.set(symbol, { at, time: 0, bid: 0, ask: 0, bar: null, done: [], fill: [] });
    return out.get(symbol)!;
  };
  const bars = new Map<string, RawBar[]>();
  for (const line of text.split(/\r?\n/)) {
    const f = line.split(',');
    if (f[0] === 'Q' && f.length >= 5) {
      const e = get(f[1]);
      const [t, bid, ask] = [Number(f[2]), Number(f[3]), Number(f[4])];
      if (!e || !(t > 0 && bid > 0)) continue;
      e.time = serverToUtc(t * 1000, rule);
      e.bid = bid;
      e.ask = ask;
    } else if (f[0] === 'B' && f.length >= 7) {
      const e = get(f[1]);
      const [t, o, h, l, c] = f.slice(2, 7).map(Number);
      if (!e || !(t > 0 && o > 0 && h >= l)) continue;
      const sym = normalizeSymbol(f[1]).toLowerCase();
      if (!bars.has(sym)) bars.set(sym, []);
      bars.get(sym)!.push({ t: serverToUtc(t * 1000, rule), o, h, l, c });
    } else if (f[0] === 'F' && f.length >= 7) {
      const e = get(f[1]);
      const [t, o, h, l, c] = f.slice(2, 7).map(Number);
      if (!e || !(t > 0 && o > 0 && h >= l)) continue;
      e.fill.push({ t: serverToUtc(t * 1000, rule), o, h, l, c });
    }
  }
  for (const e of out.values()) e.fill.sort((a, b) => a.t - b.t);
  for (const [sym, list] of bars) {
    const e = out.get(sym)!;
    list.sort((a, b) => a.t - b.t);
    e.bar = list.at(-1) ?? null;
    e.done = list.slice(0, -1);
  }
  for (const [sym, e] of out) if (!e.bid) out.delete(sym);
  return out;
}

/** C の行を読む: 銘柄 → EA の銘柄名と、サーバー時刻の時の初め（UTC 形式のミリ秒）→ 本数 */
export function parseCounts(text: string): Map<string, { raw: string; hours: Map<number, number> }> {
  const out = new Map<string, { raw: string; hours: Map<number, number> }>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('C,')) continue;
    const f = line.split(',');
    const symbol = normalizeSymbol(f[1] ?? '').toLowerCase();
    const [h, n] = [Number(f[2]), Number(f[3])];
    if (!(symbol in SYMBOL_DIGITS) || !(h > 0 && n > 0)) continue;
    if (!out.has(symbol)) out.set(symbol, { raw: f[1], hours: new Map() });
    out.get(symbol)!.hours.set(h * 1000, n);
  }
  return out;
}

/**
 * MT4 の方が足を多く持っている時間（サーバー時刻の時の初め。古い順）。own は取り込み済みの足（UTC）。
 * 休みの時間は MT4 も 0 本（C の行が無い）なので、抜けと間違えない
 */
export function missingHours(mt4: ReadonlyMap<number, number>, own: readonly RawBar[]): number[] {
  const offsets = new Map<number, number>();
  const mine = new Map<number, number>();
  for (const b of own) {
    const hu = Math.floor(b.t / HOUR);
    let off = offsets.get(hu);
    if (off === undefined) offsets.set(hu, (off = serverOffsetMinutes(rule, b.t) * 60_000));
    const h = Math.floor((b.t + off) / HOUR) * HOUR;
    mine.set(h, (mine.get(h) ?? 0) + 1);
  }
  return [...mt4]
    .filter(([h, n]) => n > (mine.get(h) ?? 0))
    .map(([h]) => h)
    .sort((a, b) => a - b);
}

/** 途中に足を入れた範囲（UTC）。FP はこれを見て、開いたままのチャートのその月を読み直す */
export interface FillRecord {
  /** Mac の時計 */
  at: number;
  from: number;
  to: number;
}

interface TitanInfo {
  months: string[];
  /** 最初と最後の足の時刻（UTC） */
  from: number;
  to: number;
}

interface Manifest {
  symbols: Record<string, { digits: number; months: string[]; titan?: TitanInfo }>;
}

export interface BarsStatus {
  dir: string;
  /** 共有フォルダが見つかったか */
  found: boolean;
  lastSync: number | null;
  error: string | null;
  /** 銘柄ごとの TitanFX の足の最後の時刻（UTC） */
  latest: Record<string, number>;
  /** MT4 が書いたサーバー時刻と GMT の差（分）と、アプリの決まり（ny-close）での差 */
  offset: { mt4: number; app: number; at: number } | null;
  /** 最後に価格が直接届いた時刻（Mac の時計） */
  liveAt: number | null;
  /** 銘柄ごとの、途中に足を入れた範囲（新しい 20 個） */
  fills: Record<string, FillRecord[]>;
  /** 最後に EA へ頼んだ抜け（銘柄 → 時間の数）。頼むものが無ければ空 */
  asked: { at: number; hours: Record<string, number> } | null;
}

async function exists(p: string) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(file: string, data: string | Uint8Array) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** 共有フォルダを 1 回見て、変わった日を取り込む */
export class BarsSync {
  /** ファイル名 → 前回見た mtime と大きさ */
  private seen = new Map<string, string>();
  private running = false;
  /** 取り込みは 1 つずつ（フォルダの取り込みと直接届いた足が同じファイルを書くため） */
  private chain: Promise<unknown> = Promise.resolve();
  /** 銘柄 → 直接届いた今の価格 */
  readonly ticks = new Map<string, LiveTick>();
  /** 価格が届いた・終わった足を取り込んだときに呼ぶ（/api/mt4/stream で FP へ流す） */
  readonly listeners = new Set<(symbol: string) => void>();
  /** 銘柄 → 直接届いた終わった足のうち、取り込んだ最後の時刻 */
  private directUntil = new Map<string, number>();
  status: BarsStatus;

  constructor(
    readonly dir: string,
    readonly dataDir: string,
  ) {
    this.status = { dir, found: false, lastSync: null, error: null, latest: {}, offset: null, liveAt: null, fills: {}, asked: null };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  /** EA から直接届いた本文。今の価格を覚え、新しく終わった 1 分足があれば取り込む */
  async receive(text: string, at = Date.now()): Promise<void> {
    const got = parseTickBody(text, at);
    if (!got.size) return;
    this.status.liveAt = at;
    const fresh: [string, { range: [number, number]; bars: RawBar[] }][] = [];
    for (const [symbol, tick] of got) {
      this.ticks.set(symbol, tick);
      for (const l of this.listeners) l(symbol);
      const last = tick.done.at(-1);
      // 今日の足をまとめて送ってきたとき（EA が送り始めた直後）は、取り込み済みの時刻まででも入れ直す（抜けていた足を埋める）
      if (!last || (last.t <= (this.directUntil.get(symbol) ?? -Infinity) && tick.done.length <= 2)) continue;
      // 範囲は続いている足ごとに分ける（今日の足をまとめて送ってきたとき、MT4 がまだ取ってきていない分の足を、取り込み済みの足から消さないように）
      for (const run of runsOf(tick.done)) fresh.push([symbol, { range: [run[0].t, run[run.length - 1].t + 60_000], bars: run }]);
    }
    // 頼んだ抜けの足（取り込み済みの時刻より前でも入れる）
    for (const [symbol, tick] of got) for (const run of runsOf(tick.fill)) fresh.push([symbol, { range: [run[0].t, run[run.length - 1].t + 60_000], bars: run }]);
    if (!fresh.length) return;
    await this.serial(async () => {
      const manifest = await this.readManifest();
      const bySymbol = new Map<string, { range: [number, number]; bars: RawBar[] }[]>();
      for (const [symbol, d] of fresh) bySymbol.set(symbol, [...(bySymbol.get(symbol) ?? []), d]);
      for (const [symbol, list] of bySymbol) {
        await this.importSymbol(symbol, list, manifest);
        this.directUntil.set(symbol, Math.max(...list.map((d) => d.range[1] - 60_000)));
      }
      await this.writeManifest(manifest);
    });
    // 終わった足を足したことも知らせる（FP がすぐ読み込む）
    for (const symbol of new Set(fresh.map(([s]) => s))) for (const l of this.listeners) l(symbol);
  }

  /**
   * EA が送ってきた 1 時間ごとの足の数（C の行）と、取り込み済みの足を比べ、MT4 の方が多い時間を頼む返事を作る
   * （G,<EA の銘柄名>,<時の初め（サーバー時刻の秒）>。新しい時間から）。C の行が無ければ空
   */
  async requests(text: string): Promise<string> {
    const counts = parseCounts(text);
    if (!counts.size) return '';
    const lines: string[] = [];
    const asked: Record<string, number> = {};
    for (const [symbol, { raw, hours }] of counts) {
      const keys = [...hours.keys()];
      const from = serverToUtc(Math.min(...keys), rule);
      const to = serverToUtc(Math.max(...keys), rule) + HOUR;
      const own = await this.readTitan(symbol, from - HOUR, to + HOUR);
      const miss = missingHours(hours, own).slice(-ASK_PER_SYMBOL).reverse();
      for (const h of miss) lines.push(`G,${raw},${h / 1000}`);
      if (miss.length) asked[symbol] = miss.length;
    }
    this.status.asked = { at: Date.now(), hours: asked };
    return lines.slice(0, ASK_TOTAL).join('\n');
  }

  /** 取り込み済みの TitanFX の足のうち [from, to)（UTC） */
  private async readTitan(symbol: string, from: number, to: number): Promise<RawBar[]> {
    const digits = SYMBOL_DIGITS[symbol];
    const keys = new Set<string>();
    for (let t = from; t < to + DAY; t += DAY) keys.add(monthKey(Math.min(t, to - 1)));
    const out: RawBar[] = [];
    for (const key of [...keys].sort()) {
      const file = path.join(this.dataDir, symbol, 'titan', `${key}.bin`);
      if (!(await exists(file))) continue;
      for (const b of decodeBars(await readFile(file), digits)) if (b.t >= from && b.t < to) out.push(b);
    }
    return out;
  }

  async sync(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.serial(() => this.syncOnce());
      this.status.error = null;
    } catch (e) {
      this.status.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.status.lastSync = Date.now();
      this.running = false;
    }
  }

  private async syncOnce() {
    this.status.found = await exists(this.dir);
    if (!this.status.found) return;
    const names = await readdir(this.dir);
    await this.readStatus(names);
    // 銘柄ごとのフォルダ（USDJPY/USDJPY_2026.10.csv）の中も見る。じかに置いたファイルも読む
    const files: string[] = [];
    for (const name of names) {
      const st = await stat(path.join(this.dir, name)).catch(() => null);
      if (st?.isDirectory()) for (const sub of await readdir(path.join(this.dir, name)).catch(() => [])) files.push(path.join(name, sub));
      else files.push(name);
    }
    /** 銘柄 → 変わったファイル */
    const changed = new Map<string, { name: string; start: number; end: number; sig: string; live?: boolean }[]>();
    for (const name of files) {
      const liveSymbol = parseLiveFileName(path.basename(name));
      const p = liveSymbol ? { symbol: liveSymbol, start: 0, end: 0, live: true } : parseBarFileName(path.basename(name));
      if (!p) continue;
      const st = await stat(path.join(this.dir, name)).catch(() => null);
      if (!st) continue;
      const sig = `${st.mtimeMs}/${st.size}`;
      if (this.seen.get(name) === sig) continue;
      if (!changed.has(p.symbol)) changed.set(p.symbol, []);
      changed.get(p.symbol)!.push({ name, start: p.start, end: p.end, sig, live: 'live' in p });
    }
    // 直近のファイルは月ごとのファイルの後に入れる（重なる所は、新しい方 = 直近のファイルの足にする）
    for (const list of changed.values()) list.sort((a, b) => Number(!!a.live) - Number(!!b.live));
    if (!changed.size) return;

    const manifest = await this.readManifest();
    for (const [symbol, files] of changed) await this.importSymbol(symbol, await this.readFiles(files), manifest);
    // 取り込めたものだけ「見た」にする（途中で失敗したら次の回にもう一度）
    for (const files of changed.values()) for (const f of files) this.seen.set(f.name, f.sig);
    await this.writeManifest(manifest);
  }

  private async readManifest(): Promise<Manifest> {
    const manifestFile = path.join(this.dataDir, 'manifest.json');
    return (await exists(manifestFile)) ? JSON.parse(await readFile(manifestFile, 'utf8')) : { symbols: {} };
  }

  private async writeManifest(manifest: Manifest) {
    const manifestFile = path.join(this.dataDir, 'manifest.json');
    await mkdir(this.dataDir, { recursive: true });
    // npm run import-data が同時に書いた分を消さないよう、書く直前に読み直して titan と months だけ入れる
    const latest: Manifest = (await exists(manifestFile)) ? JSON.parse(await readFile(manifestFile, 'utf8')) : { symbols: {} };
    for (const [symbol, e] of Object.entries(manifest.symbols)) {
      if (!e.titan) continue;
      const cur = (latest.symbols[symbol] ??= { digits: e.digits, months: [] });
      cur.titan = e.titan;
      cur.months = [...new Set([...cur.months, ...e.titan.months])].sort();
    }
    await writeAtomic(manifestFile, JSON.stringify(latest, null, 2));
  }

  /** 共有フォルダのファイルを読む。受け持つ範囲は、月・日のファイルはその期間の初め〜最後の足、直近のファイルは中の最初の足〜最後の足 */
  private async readFiles(files: { name: string; start: number; end: number; live?: boolean }[]) {
    return Promise.all(
      files.map(async (f) => {
        const bars = parseBarCsv(await readFile(path.join(this.dir, f.name), 'utf8')).map((b) => ({ ...b, t: serverToUtc(b.t, rule) }));
        // 最後の足より後は消さない（直接届いた今日の足を、昨日までの月のファイルで消さないように）
        const end = (bars.at(-1)?.t ?? -Infinity) + 60_000;
        const range: [number, number] = f.live ? [bars[0]?.t ?? 0, end] : [rangeUtc(f.start, f.end)[0], Math.min(rangeUtc(f.start, f.end)[1], end)];
        return { range, bars };
      }),
    );
  }

  private async importSymbol(symbol: string, all: { range: [number, number]; bars: RawBar[] }[], manifest: Manifest) {
    const digits = SYMBOL_DIGITS[symbol];
    const parsed = all.filter((d) => d.range[1] > d.range[0]);
    if (!parsed.length) return;
    // 変わったファイルがかかる UTC の月ごとに、取り込み済みの足と合わせて書き直す
    // （サーバー時刻の月は、UTC では前の月の終わりの数時間から始まるので 2 か月にかかる）
    const months = new Set<string>();
    for (const d of parsed) {
      months.add(monthKey(d.range[0]));
      months.add(monthKey(d.range[1] - 1));
    }
    const outDir = path.join(this.dataDir, symbol, 'titan');
    await mkdir(outDir, { recursive: true });
    const entry = (manifest.symbols[symbol] ??= { digits, months: [] });
    const info: TitanInfo = entry.titan ?? { months: [], from: Infinity, to: -Infinity };
    /** 前に取り込んでいた最後の足。これより前に新しく入った足は「抜けを埋めた」 */
    const oldTo = info.to;
    let fillFrom = Infinity;
    let fillTo = -Infinity;
    for (const key of months) {
      const file = path.join(outDir, `${key}.bin`);
      const old = (await exists(file)) ? decodeBars(await readFile(file), digits) : [];
      const merged = mergeFiles(old, parsed).filter((b) => monthKey(b.t) === key);
      if (!merged.length) continue;
      const had = new Set(old.map((b) => b.t));
      for (const b of merged)
        if (b.t < oldTo && !had.has(b.t)) {
          fillFrom = Math.min(fillFrom, b.t);
          fillTo = Math.max(fillTo, b.t);
        }
      const bytes = encodeBars(merged, digits);
      const prev = (await exists(file)) ? await readFile(file) : null;
      if (!prev || Buffer.compare(prev, bytes) !== 0) await writeAtomic(file, bytes);
      if (!info.months.includes(key)) info.months.push(key);
      info.from = Math.min(info.from, merged[0].t);
      info.to = Math.max(info.to, merged[merged.length - 1].t);
    }
    if (!info.months.length) return;
    info.months.sort();
    entry.titan = info;
    this.status.latest[symbol] = info.to;
    if (fillFrom <= fillTo) this.status.fills[symbol] = [...(this.status.fills[symbol] ?? []), { at: Date.now(), from: fillFrom, to: fillTo + 60_000 }].slice(-20);
  }

  private async readStatus(names: string[]) {
    if (!names.includes('_status.csv')) return;
    const text = await readFile(path.join(this.dir, '_status.csv'), 'utf8').catch(() => '');
    const row = text.split(/\r?\n/)[1]?.split(',');
    const m = row && /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2})/.exec(row[1] ?? '');
    const off = row ? Number(row[2]) : NaN;
    if (!m || !Number.isFinite(off)) return;
    const gmt = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    this.status.offset = { mt4: Math.round(off / 60), app: serverOffsetMinutes(rule, gmt), at: gmt };
  }

  /** 起動時: 取り込み済みの最後の時刻を manifest から読む */
  async loadLatest() {
    const manifestFile = path.join(this.dataDir, 'manifest.json');
    if (!(await exists(manifestFile))) return;
    const manifest: Manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    for (const [symbol, e] of Object.entries(manifest.symbols)) if (e.titan) this.status.latest[symbol] = e.titan.to;
  }
}

/**
 * R_ExportBarsHistory（EA）が、起動したときと取引を建てた・決済したときに書く取引履歴（R_ExportHistory と同じ形式）。
 * 共有フォルダ（fxp_bars）の 1 つ上の MQL4/Files にある。環境変数 FXP_HISTORY_FILE で変えられる
 */
export const historyFileOf = (barsDir: string) => process.env.FXP_HISTORY_FILE ?? path.join(path.dirname(barsDir), 'fx_practice_history.csv');

export function mt4Bars(dir = process.env.FXP_BARS_DIR ?? DEFAULT_BARS_DIR, dataDir = path.resolve('public/data')): Plugin {
  return {
    name: 'fxp-mt4-bars',
    configureServer(server) {
      // テスト（vitest）も vite の設定を読むが、そこでは見張らない
      if (process.env.VITEST) return;
      // server/ のファイルを変えると Vite は同じプロセスの中で起動し直す。続けて 2 回起動し直すと、間のサーバーは一度も待ち受けず
      // 'close' も来ないので、古い受け口（80 番）が残って価格を横取りし、ライブが止まった（2026-12-01）。前の分はここで必ず止める
      const g = globalThis as { __fxpBarsStop?: () => void };
      g.__fxpBarsStop?.();
      const sync = new BarsSync(dir, dataDir);
      void sync.loadLatest().then(() => sync.sync());
      const timer = setInterval(() => void sync.sync(), 15_000);
      timer.unref();
      const receiver = startTickReceiver(sync);
      const stop = () => {
        clearInterval(timer);
        receiver?.stop();
        sync.listeners.clear();
      };
      g.__fxpBarsStop = stop;
      server.httpServer?.on('close', stop);
      // 価格のアラート（全部のプロジェクト・全部の銘柄。FP の画面がどこを開いていても、ライブでなくても見張る。2026-11-27）
      const alerts = new AlertBook(alertsFile(process.env.FXP_PROJECT_DIR || DEFAULT_PROJECT_DIR), notifyAll);
      const rci = new RciSource(dataDir, SYMBOL_DIGITS);
      sync.listeners.add((sym) => {
        const tick = sync.ticks.get(sym);
        if (!tick || Date.now() - tick.at > 10_000) return;
        void alerts.check(sym, { bid: tick.bid, bar: tick.bar, done: [...tick.done, ...tick.fill] }, SYMBOL_DIGITS[sym] ?? 5).catch(() => {});
        // RCI のアラート。取り込み（manifest を書く）と重なって読めなければ、次の価格で見直す
        void alerts
          .checkRci(sym, { bid: tick.bid, bar: tick.bar }, sync.status.latest[sym] ?? null, (tf, period) => rci.value(sym, tf, period, tick.bid, tick.bar!.t))
          .catch(() => {});
      });
      // LINE（設定の「通知」）と、RCI の 0 付近のアラートなど FP の画面から頼まれた通知
      server.middlewares.use('/api/line', (req, res) => {
        line.handle(req, res).catch(() => {
          res.statusCode = 500;
          res.end();
        });
      });
      server.middlewares.use('/api/alerts', (req, res) => {
        const u = new URL(req.url ?? '', 'http://x');
        const sub = u.pathname;
        alerts.handle(req, res, sub === '/' ? '' : sub, u.searchParams.get('kind') === 'rci' ? 'rci' : 'price').catch((e) => {
          // 読めないときは 503（FP は一覧を受け取れないので、アラートを送り直さない）
          res.statusCode = 503;
          res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
        });
      });
      // ライブ: 直接届いた今の価格（?sym=usdjpy）。10 秒より古ければ届いていないとみなす
      const liveJson = (sym: string) => {
        const tick = sync.ticks.get(sym);
        return JSON.stringify({ tick: tick && Date.now() - tick.at < 10_000 ? { ...tick, done: undefined } : null, latest: sync.status.latest[sym] ?? null });
      };
      server.middlewares.use('/api/mt4/tick', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(liveJson(new URL(req.url ?? '', 'http://x').searchParams.get('sym') ?? ''));
      });
      // 同じものを、届いた瞬間に流し続ける（Server-Sent Events。FP はライブの間だけつなぐ）
      server.middlewares.use('/api/mt4/stream', (req, res) => {
        const sym = new URL(req.url ?? '', 'http://x').searchParams.get('sym') ?? '';
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        const send = (s: string) => s === sym && res.write(`data: ${liveJson(sym)}\n\n`);
        send(sym);
        sync.listeners.add(send);
        // つながっているかを確かめるため、15 秒ごとに空の行を送る
        const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
        req.on('close', () => {
          clearInterval(ping);
          sync.listeners.delete(send);
        });
      });
      server.middlewares.use('/api/bars/status', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(sync.status));
      });
      // MT5 の口座の一覧（「新しい検証」の口座に出す）
      server.middlewares.use('/api/mt5/accounts', async (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(await mt5Accounts()));
      });
      // ?account=<口座番号> なら MT5 のその口座、無ければ MT4（TitanFX）
      // 取引履歴: ?since=<前回の mtime> と同じなら中身は返さない（1 分ごとに見に来るため）
      server.middlewares.use('/api/mt4/history', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        const q = new URL(req.url ?? '', 'http://x').searchParams;
        const login = q.get('account');
        const file = login === null ? historyFileOf(dir) : mt5File(login);
        if (!file) return res.end(JSON.stringify({ found: false }));
        const st = await stat(file).catch(() => null);
        if (!st) return res.end(JSON.stringify({ found: false, file }));
        const mtime = Math.round(st.mtimeMs);
        const since = Number(q.get('since'));
        if (since === mtime) return res.end(JSON.stringify({ found: true, file, mtime }));
        const text = await readFile(file, 'utf8').catch(() => null);
        res.end(JSON.stringify(text === null ? { found: false, file } : { found: true, file, mtime, text }));
      });
    },
  };
}

/**
 * T580 の EA から 1 秒ごとに届く価格を受け取る（家のネットワークから。Dropbox は通さない）。
 * 受け付けるのは POST /fxp/tick だけ（プロジェクトなどの API は開かない）。番号は環境変数 FXP_TICK_PORT（初期値 80。0 で止める）
 */
export function startTickReceiver(sync: BarsSync, port = Number(process.env.FXP_TICK_PORT ?? 80)): { server: Server; stop: () => void } | null {
  if (!port) return null;
  const srv = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/fxp/tick') {
      res.statusCode = 404;
      return res.end();
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) req.destroy();
      else chunks.push(c);
    });
    req.on('end', async () => {
      const text = Buffer.concat(chunks).toString('utf8');
      // 足の数（C の行）が来たら、抜けている時間を頼む返事にする（ふつうの送りは待たせない）
      const ask = /^C,/m.test(text) ? await sync.requests(text).catch(() => '') : '';
      res.end(ask ? `ok\n${ask}\n` : 'ok');
      void sync.receive(text).catch((e) => (sync.status.error = e instanceof Error ? e.message : String(e)));
    });
  });
  // 使い回しの接続を、こちらから切らない。Node の初期値（5 秒）だと、価格が 5 秒動かなかった後に EA がちょうど切れた接続へ送って失敗し、
  // EA は 30 秒待ってから送り直すので、ライブが 30 秒止まることがあった（2026-12-01）
  srv.keepAliveTimeout = 10 * 60_000;
  // 開発サーバーが自分で起動し直したとき（server/ のファイルを変えたときなど）は、前の受け口が閉じる前にここへ来るので、
  // 番号が使われていたら 3 秒おきに開き直す（2026-10-30 に、起動し直しのあと受け口が無くなり、ライブが止まった）
  let tries = 0;
  let stopped = false;
  srv.on('error', (e: NodeJS.ErrnoException) => {
    if (stopped) return;
    if (e.code === 'EADDRINUSE' && tries++ < 100) {
      setTimeout(() => !stopped && srv.listen(port, '0.0.0.0'), 3000).unref();
      return;
    }
    console.warn(`[fxp] 価格を受け取る ${port} 番を開けませんでした: ${e.message}`);
  });
  srv.listen(port, '0.0.0.0');
  srv.unref();
  return {
    server: srv,
    stop: () => {
      stopped = true;
      srv.close();
      // EA がつないだままの接続も切る（切らないと、古い方に届き続ける）
      srv.closeAllConnections();
    },
  };
}
