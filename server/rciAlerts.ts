// RCI のアラートのために、今の RCI の値を求める（2026-11-30）。
// FP の画面と同じく、取り込み済みの 1 分足（TitanFX。無い所は Dukascopy）から時間足を作り、今の足は届いた価格を終値として計算する。

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeMonth, type PriceBars } from '../src/core/binfmt.ts';
import { aggregate, periodStartUtc, TIMEFRAMES, type Timeframe } from '../src/core/candles.ts';
import { DEFAULT_SERVER_RULE } from '../src/core/time.ts';
import { mergeSources, type Manifest } from '../src/data/store.ts';
import { rciAt } from '../src/indicators/calc.ts';

/** 遡る月の上限（W1・MN は足りなければ計算しない） */
const MAX_MONTHS = 30;
/** 終わった足の値を覚えておく時間（後から抜けが埋まることがあるので、時々読み直す） */
const KEEP_MS = 10 * 60_000;

async function readBin(file: string, digits: number): Promise<PriceBars> {
  try {
    const b = await readFile(file);
    return decodeMonth(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, digits);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { bid: [], ask: [] };
    throw e;
  }
}

export class RciSource {
  /** 銘柄・時間足・期間 → 今の足より前の終値（今の足が変わったら作り直す。キーは今あるアラートの分だけ） */
  private cache = new Map<string, { start: number; at: number; closes: number[] }>();

  constructor(
    readonly dataDir: string,
    private readonly digits: Record<string, number>,
  ) {}

  /** できかけの 1 分足の時刻が barT、価格が bid のときの RCI。足りなければ NaN */
  async value(sym: string, tf: string, period: number, bid: number, barT: number): Promise<number> {
    if (!(tf in TIMEFRAMES) || !(sym in this.digits)) return NaN;
    const start = periodStartUtc(barT, tf as Timeframe, DEFAULT_SERVER_RULE);
    const key = `${sym}|${tf}|${period}`;
    let c = this.cache.get(key);
    if (!c || c.start !== start || Date.now() - c.at > KEEP_MS) {
      c = { start, at: Date.now(), closes: await this.closes(sym, tf as Timeframe, start, period - 1) };
      if (this.cache.size > 200) this.cache.clear();
      this.cache.set(key, c);
    }
    if (c.closes.length < period - 1) return NaN;
    return rciAt([...c.closes, bid], c.closes.length, period);
  }

  /** start より前の、その時間足の終値を新しい方から n 本（古い順） */
  private async closes(sym: string, tf: Timeframe, start: number, n: number): Promise<number[]> {
    const manifest = JSON.parse(await readFile(path.join(this.dataDir, 'manifest.json'), 'utf8')) as Manifest;
    const info = manifest.symbols[sym];
    if (!info) return [];
    const digits = this.digits[sym];
    let m1: PriceBars['bid'] = [];
    const d = new Date(start);
    let ym = d.getUTCFullYear() * 12 + d.getUTCMonth();
    for (let i = 0; i < MAX_MONTHS; i++, ym--) {
      const m = `${Math.floor(ym / 12)}-${String((ym % 12) + 1).padStart(2, '0')}`;
      const duka = await readBin(path.join(this.dataDir, sym, `${m}.bin`), digits);
      const month = info.titan?.months.includes(m) ? mergeSources(duka, await readBin(path.join(this.dataDir, sym, 'titan', `${m}.bin`), digits), info.titan).bid : duka.bid;
      m1 = month.filter((b) => b.t < start).concat(m1);
      const bars = aggregate(m1, tf, DEFAULT_SERVER_RULE);
      // 一番古い足は月の途中からかもしれないので、1 本多く取れてから使う
      if (bars.length > n) return bars.slice(-n).map((b) => b.c);
    }
    return [];
  }
}
