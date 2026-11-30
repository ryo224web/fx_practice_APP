import { expect, it } from 'vitest';
import { connectedLines, type Drawing } from '../src/chart/drawings';

const line = (id: string, a: number, b: number, extra: Partial<Drawing> = {}): Drawing => ({
  id,
  kind: 'trend',
  points: [
    { t: a, p: a },
    { t: b, p: b },
  ],
  color: '#fff',
  tf: 'M1',
  ...extra,
});
const ids = (l: Drawing[]) => l.map((d) => d.id).sort();

it('前の線は、同じ時間足で端の点が重なるものをたどる', () => {
  const list = [line('a', 1, 2), line('b', 2, 3), line('c', 3, 4), line('far', 8, 9), line('m15', 4, 5, { tf: 'M15' })];
  expect(ids(connectedLines(list, 'b'))).toEqual(['a', 'b', 'c']);
  expect(ids(connectedLines(list, 'far'))).toEqual(['far']);
});

it('新しい線は、同じポリラインだけ（同じ点から続けて引いた別のポリラインは含めない。動かして離れても仲間）', () => {
  const list = [line('a', 1, 2, { poly: 'x' }), line('b', 50, 60, { poly: 'x' }), line('c', 2, 3, { poly: 'y' }), line('old', 2, 7)];
  expect(ids(connectedLines(list, 'a'))).toEqual(['a', 'b']);
  expect(ids(connectedLines(list, 'old'))).toEqual(['old']);
});

it('トレンドライン以外は空', () => {
  expect(connectedLines([line('h', 1, 1, { kind: 'hline' })], 'h')).toEqual([]);
});
