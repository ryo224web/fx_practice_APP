import { describe, expect, it } from 'vitest';
import { aligned, newRciCache, rciDir, type RciDir } from '../src/ui/rciMonitor';
import { rciAt } from '../src/indicators/calc';

const up = Array.from({ length: 40 }, (_, i) => 100 + i + (i % 3) * 0.3);
describe('rciDir', () => {
  it('今の足は今の価格で計算し、1 本前の足と比べる', () => {
    const k = 30;
    const r = rciDir(up, k, 25, 50);
    expect(r.value).toBeCloseTo(rciAt(up, k, 25, 50));
    expect(r.dir).toBe(-1); // 今の価格が大きく下がれば下向き
    expect(rciDir(up, k, 25, 200).dir).toBe(0); // 前の足も 100 で、高い順位は変わらない
  });
  it('新しい足ができかけているときは、k の次の足として計算する', () => {
    const r = rciDir(up.slice(0, 31), 30, 25, 10, true);
    expect(r.value).toBeCloseTo(rciAt([...up.slice(0, 31), 10], 31, 25));
    expect(r.dir).toBe(-1);
  });
  it('足が足りなければ計算しない', () => {
    expect(rciDir(up, 10, 25, 100)).toEqual({ value: NaN, dir: 0 });
  });
});

describe('余裕（margin）', () => {
  // 長く上げたあと、少しだけ押す（RCI は少し下がる）
  // 40 本下げてから 40 本上げ（RCI は -100 から +100 へ）、最後に少しだけ押す
  const closes = [...Array.from({ length: 40 }, (_, i) => 140 - i), ...Array.from({ length: 40 }, (_, i) => 101 + i), 139.5, 139];
  const k = closes.length - 1;
  it('余裕が無ければ、1 本前より下がっただけで下向き', () => {
    expect(rciDir(closes, k, 25, closes[k], false, 0).dir).toBe(-1);
  });
  it('余裕があれば、一番高い値からの下げが余裕より小さい間は上向きのまま', () => {
    const r = rciDir(closes, k, 25, closes[k], false, 15);
    const peak = rciAt(closes, 79, 25);
    expect(peak - r.value).toBeLessThan(15);
    expect(r.dir).toBe(1);
  });
  it('余裕より大きく下げたら下向き', () => {
    const r = rciDir(closes, k, 25, 120, false, 15);
    expect(rciAt(closes, 79, 25) - r.value).toBeGreaterThan(15);
    expect(r.dir).toBe(-1);
  });
  it('覚えた値を使っても同じ結果', () => {
    const c = newRciCache();
    for (const m of [0, 5, 15, 30]) for (const p of [100, 139, 120]) expect(rciDir(closes, k, 25, p, false, m, c)).toEqual(rciDir(closes, k, 25, p, false, m));
  });
});

describe('aligned', () => {
  const d = (dir: 1 | -1 | 0): RciDir => ({ value: 0, dir });
  const all = (dir: 1 | -1 | 0) => ({ M1: d(dir), M5: d(dir), M15: d(dir), H1: d(dir), H4: d(dir), D1: d(dir) });
  it('全部同じ向きならその向き', () => {
    expect(aligned(all(1), [])).toBe(1);
    expect(aligned(all(-1), [])).toBe(-1);
  });
  it('1 つでも違えば・横ばいがあればそろっていない', () => {
    expect(aligned({ ...all(1), H4: d(-1) }, [])).toBe(0);
    expect(aligned({ ...all(1), D1: d(0) }, [])).toBe(0);
  });
  it('外した時間足は見ない', () => {
    expect(aligned({ ...all(1), H4: d(-1) }, ['H4'])).toBe(1);
  });
});
