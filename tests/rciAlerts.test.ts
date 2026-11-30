import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AlertBook, rciHit, type PriceAlert } from '../server/priceAlerts';
import { RciSource } from '../server/rciAlerts';
import { aggregate, periodStartUtc } from '../src/core/candles';
import { DEFAULT_SERVER_RULE } from '../src/core/time';
import { snapRci } from '../src/chart/rciAlerts';
import { rciAt } from '../src/indicators/calc';
import { mkdirSync, writeFileSync } from 'node:fs';

const A = (id: string, p: number, inside = false): PriceAlert => ({ id, sym: 'usdjpy', p, t: 0, tf: 'M15', rci: { period: 25, ...(inside ? { inside } : {}) } });
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'fxp-rci-'));

describe('RCI のアラート', () => {
  it('来たら（上からも下からも）・内側に入ったら', () => {
    expect(rciHit(A('a', 20), 25, 20)).toBe(true);
    expect(rciHit(A('a', 20), 10, 21)).toBe(true);
    expect(rciHit(A('a', 20), 20, 30)).toBe(false);
    expect(rciHit(A('a', 20, true), 25, 18)).toBe(true);
    expect(rciHit(A('a', 20, true), -30, -20)).toBe(true);
    expect(rciHit(A('a', 20, true), 10, 25)).toBe(false);
    expect(rciHit(A('a', 20, true), 30, -30)).toBe(false);
  });

  it('近くの決まった値に寄せる', () => {
    expect([18, 22.4, -81, 1, 50.4, 140].map(snapRci)).toEqual([20, 20, -80, 0, 50, 100]);
  });

  it('1 回目では鳴らさず、当たったら 1 回だけ鳴らして外す。価格のアラートとは別々に置き換える', async () => {
    const notes: string[] = [];
    const book = new AlertBook(path.join(tmp(), 'alerts.json'), (t, b) => notes.push(`${t} ${b}`));
    await book.replace('usdjpy', [{ id: 'p', sym: 'usdjpy', p: 20, t: 0 }]);
    await book.replace('usdjpy', [A('r', 20, true), A('q', 90)], 'rci');
    expect((await book.list()).map((a) => a.id)).toEqual(['p', 'r', 'q']);
    let v = 10;
    const at = (now: number) => book.checkRci('usdjpy', { bid: 150, bar: { t: 0, h: 150, l: 150 } }, 0, async () => v, now);
    await at(0);
    for (let s = 1; s <= 62; s++) await at(s * 1000);
    expect(notes).toEqual([]);
    v = 40;
    await at(63_000);
    v = 15;
    await at(64_000);
    expect(notes).toEqual(['USDJPY M15 RCI25 ±20 の内側に入りました（今 15.0）']);
    await book.replace('usdjpy', [A('r', 20, true), A('q', 90)], 'rci');
    expect((await book.list()).map((a) => a.id)).toEqual(['p', 'q']);
    await book.replace('usdjpy', []);
    expect((await book.list()).map((a) => a.id)).toEqual(['q']);
    // 価格が途切れたあとは、足が埋まるまで待ち、前の値とは比べない
    v = 95;
    await at(1_000_000);
    await at(1_061_000);
    expect(notes.length).toBe(1);
    v = 80;
    await at(1_062_000);
    expect(notes.length).toBe(2);
  });

  it('足の変わり目は、終わった 1 分足が取り込まれるまで（5 秒まで）見ない', async () => {
    const book = new AlertBook(path.join(tmp(), 'alerts.json'), () => {});
    await book.replace('usdjpy', [A('r', 20)], 'rci');
    let n = 0;
    const at = (now: number, t: number, latest: number) => book.checkRci('usdjpy', { bid: 150, bar: { t, h: 150, l: 150 } }, latest, async () => (n++, 0), now);
    for (let s = 0; s <= 61; s++) await at(s * 1000, 0, 0);
    const before = n;
    await at(62_000, 120_000, 0);
    expect(n).toBe(before);
    await at(63_000, 120_000, 60_000);
    expect(n).toBe(before + 1);
    await at(64_000, 180_000, 60_000);
    expect(n).toBe(before + 1);
    await at(69_000, 180_000, 60_000);
    expect(n).toBe(before + 2);
  });

  it('値は、1 分足から作った時間足の終値と今の価格で計算したものと同じ（月をまたぐ）', async () => {
    const dir = tmp();
    const t0 = Date.UTC(2026, 9, 28);
    const m1 = Array.from({ length: 5 * 1440 }, (_, i) => {
      const c = Math.round((150 + Math.sin(i / 170) + Math.sin(i / 31) * 0.3) * 1000) / 1000;
      return { t: t0 + i * 60_000, o: c, h: c, l: c, c };
    });
    mkdirSync(path.join(dir, 'usdjpy', 'titan'), { recursive: true });
    for (const m of ['2026-10', '2026-11']) {
      const bars = m1.filter((b) => new Date(b.t).toISOString().startsWith(m));
      const v = new Int32Array(bars.length * 9);
      bars.forEach((b, i) => v.set([b.t / 60_000, ...Array(4).fill(Math.round(b.c * 1000)), 0, 0, 0, 0], i * 9));
      writeFileSync(path.join(dir, 'usdjpy', 'titan', `${m}.bin`), new Uint8Array(v.buffer));
    }
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ symbols: { usdjpy: { digits: 3, months: ['2026-10', '2026-11'], titan: { months: ['2026-10', '2026-11'], from: m1[0].t, to: m1.at(-1)!.t } } } }));
    const src = new RciSource(dir, { usdjpy: 3 });
    for (const [tf, period] of [['M1', 78], ['M15', 25], ['H1', 52], ['H4', 9]] as const)
      for (const i of [5000, 5777, 6500]) {
        const start = periodStartUtc(m1[i].t, tf, DEFAULT_SERVER_RULE);
        const closes = [...aggregate(m1.filter((b) => b.t < start), tf, DEFAULT_SERVER_RULE).map((b) => b.c), 150.123];
        expect(await src.value('usdjpy', tf, period, 150.123, m1[i].t)).toBeCloseTo(rciAt(closes, closes.length - 1, period), 9);
      }
    expect(await src.value('usdjpy', 'D1', 78, 150, m1[6000].t)).toBeNaN();
  });
});
