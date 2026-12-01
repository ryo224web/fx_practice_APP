import { describe, expect, it } from 'vitest';
import { parseMt5Account, propStatus, type PropRules } from '../src/trade/prop';
import { parseHistoryCsv } from '../src/mt4/history';
import { mt5Accounts, mt5File } from '../server/mt5History';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const HEAD = 'ticket,open_time,type,lots,symbol,open_price,sl,tp,close_time,close_price,commission,swap,profit,comment\r\n';
const acc = (login = '1234567') => `#account,${login},Some Co,Some-Server,JPY,50,5000000.00,4950000.00,4940000.00,4900000.00,5000000.00,2026.12.02 12:00:00,2026.12.02 10:00:00\r\n`;
const ROW = '900,2026.12.02 10:00:00,sell,0.71,XAUUSD,3637.26,3641.66,3632.86,2026.12.02 11:00:00,3641.66,0.00,0.00,-50000.00,\r\n';
const rules: PropRules = { initial: 5_000_000, daily: 5, total: 10, target: 8, idleDays: 30, since: Date.UTC(2026, 10, 30) };

describe('MT5 の口座', () => {
  it('口座の行を読み、取引とは混ざらない', () => {
    const a = parseMt5Account(HEAD + acc() + ROW)!;
    expect(a).toMatchObject({ login: '1234567', balance: 4_950_000, equity: 4_940_000, stopEquity: 4_900_000, dayStart: 5_000_000 });
    expect(a.serverTime - a.gmt).toBe(7_200_000);
    const t = parseHistoryCsv(HEAD + acc() + ROW);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ ticket: 900, side: 'sell', sl: 3641.66, profit: -50000 });
  });
  it('書きかけ・別の形は使わない', () => {
    expect(parseMt5Account(HEAD + ROW)).toBeNull();
    expect(parseMt5Account(HEAD + '#account,1,x,y,JPY,50\r\n')).toBeNull();
    expect(parseMt5Account(HEAD + acc('../x'))).toBeNull();
  });
  it('S/L の無いポジションがあれば null', () => {
    expect(parseMt5Account(acc().replace('4900000.00', '-1'))!.stopEquity).toBeNull();
  });
});

describe('プロップの目安', () => {
  const a = { balance: 4_950_000, equity: 4_940_000, stopEquity: 4_900_000, dayStart: 5_000_000 };
  const now = Date.UTC(2026, 11, 2);
  it('失格・今日・目標', () => {
    const s = propStatus(rules, a, null, now);
    expect(s.totalRoom).toBe(440_000);
    expect(s.todayRoom).toBe(190_000);
    expect(s.byTotal).toBe(false);
    expect(s.afterStops).toBe(150_000);
    expect(s.toTarget).toBe(450_000);
  });
  it('全体の失格ラインの方が近ければ、今日あともそちら', () => {
    const s = propStatus(rules, { balance: 4_600_000, equity: 4_600_000, stopEquity: 4_600_000, dayStart: 4_600_000 }, null, now);
    expect(s.byTotal).toBe(true);
    expect(s.todayRoom).toBe(100_000);
  });
  it('前の日に届いた口座なら、今の残高を今日の初めとみなす', () => {
    expect(propStatus(rules, a, null, now, false).todayRoom).toBe(4_940_000 - 4_950_000 * 0.95);
  });
  it('取引が無ければ購入日から、あれば最後の取引から数える', () => {
    expect(propStatus(rules, a, null, now)).toMatchObject({ idle: 2, expires: Date.UTC(2026, 11, 30) });
    expect(propStatus(rules, a, now - 3_600_000, now)).toMatchObject({ idle: 0, expires: now - 3_600_000 + 30 * 86_400_000 });
  });
  it('プロ口座（目標なし）', () => expect(propStatus({ ...rules, target: 0 }, a, null, now).toTarget).toBeNull());
});

describe('口座ごとのファイル', () => {
  it('番号のファイルだけを返し、名前と中の番号が違うものは出さない', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'fxp-mt5-'));
    await writeFile(path.join(dir, 'fx_practice_mt5_111.csv'), HEAD + acc('111'));
    await writeFile(path.join(dir, 'fx_practice_mt5_222.csv'), HEAD + acc('333'));
    await writeFile(path.join(dir, 'other.csv'), 'x');
    expect((await mt5Accounts(dir)).map((a) => a.login)).toEqual(['111']);
    expect(mt5File('111', dir)).toBe(path.join(dir, 'fx_practice_mt5_111.csv'));
    expect(mt5File('../111', dir)).toBeNull();
    await rm(dir, { recursive: true });
  });
});
