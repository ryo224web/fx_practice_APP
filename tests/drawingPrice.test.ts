// 図形の価格を数値で打つ（水平線・リスクリワード）
import { expect, test } from 'vitest';
import { parsePrice, priceFields, priceProblem, type Drawing } from '../src/chart/drawings.ts';

const rr = (kind: 'rrbuy' | 'rrsell', entry: number, tp: number, sl: number): Drawing => ({
  id: 'x',
  kind,
  color: '#fff',
  points: [
    { t: 0, p: entry },
    { t: 60_000, p: tp },
    { t: 0, p: sl },
  ],
});

test('打った価格を読む（全角・カンマも。小数は銘柄の桁に丸める）', () => {
  expect(parsePrice('4066.28', 3)).toBe(4066.28);
  expect(parsePrice(' ４，０６６．２８ ', 3)).toBe(4066.28);
  expect(parsePrice('1.234567', 3)).toBe(1.235);
  for (const bad of ['', '.', '0', '-5', 'abc', '1.2.3', '1e5']) expect(parsePrice(bad, 3)).toBeNull();
});

test('リスクリワードは、利確・損切が建値の反対側に来る価格を断る', () => {
  const sell = rr('rrsell', 4049.674, 4032.01, 4066.28);
  expect(priceProblem(sell, 1, 4030)).toBeNull();
  expect(priceProblem(sell, 1, 4050)).toContain('利確は建値より下');
  expect(priceProblem(sell, 2, 4049)).toContain('損切は建値より上');
  expect(priceProblem(sell, 0, 4040)).toBeNull();
  expect(priceProblem(sell, 0, 4070)).toContain('損切');
  expect(priceProblem(sell, 0, 4030)).toContain('利確');
  const buy = rr('rrbuy', 100, 102, 99);
  expect(priceProblem(buy, 1, 99.5)).toContain('利確は建値より上');
  expect(priceProblem(buy, 2, 100)).toContain('損切は建値より下');
  expect(priceProblem(buy, 2, 99.9)).toBeNull();
});

test('数値の欄があるのは、水平線とリスクリワードだけ', () => {
  expect(priceFields('hline').length).toBe(1);
  expect(priceFields('rrsell').map((f) => f.name)).toEqual(['建値', '利確', '損切']);
  expect(priceFields('trend')).toEqual([]);
});
