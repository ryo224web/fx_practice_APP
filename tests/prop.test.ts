import { describe, expect, it } from 'vitest';
import { parseMt5Account, propCounts, propStatus, type PropRules } from '../src/trade/prop';
import { parseHistoryCsv } from '../src/mt4/history';
import { renderMt4 } from '../src/ui/terminal';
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
  it('決済の番号（Notion の Ticket）を読む。列の無い以前の履歴・保有中の取引には無い', () => {
    const head = HEAD.replace('comment', 'comment,deal');
    const t = parseHistoryCsv(head + acc() + ROW.replace('\r\n', 'memo,850\r\n') + '901,2026.12.02 12:00:00,buy,0.10,XAUUSD,3637.26,0,0,,,0.00,0.00,5.00,,\r\n');
    expect(t.map((x) => [x.ticket, x.deal, x.comment])).toEqual([[900, 850, 'memo'], [901, undefined, '']]);
    expect(parseHistoryCsv(HEAD + acc() + ROW)[0].deal).toBeUndefined();
    const info = { fileName: 'f', offsetHours: 0, matched: 0, checked: 0, detected: false, others: 0, auto: true, updated: 0, month: '', months: [] };
    const row = { ...t[0], openUtc: 1, closeUtc: 2, status: 'closed' as const, floating: null, matchOpen: null, matchClose: null };
    const mt5 = renderMt4([row], { ...info, account: 'MT5 x' }, 3, String);
    expect(mt5).toContain('<td>900</td><td>850</td>');
    expect(mt5.match(/<th[ >]/g)).toHaveLength(14);
    // MT4 の表は今までどおり
    const mt4 = renderMt4([row], { ...info, account: '' }, 3, String);
    expect(mt4).not.toContain('決済番号');
    expect(mt4.match(/<th[ >]/g)).toHaveLength(13);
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

describe('取引日数・回数', () => {
  const D = 86_400_000;
  const t = (open: number, close: number | null, profit = 10) => ({ openServer: open, closeServer: close, profit, swap: 0, commission: 0 });
  it('建てた日・決済した日（サーバー時刻）を数え、回数は決済した数', () => {
    expect(propCounts([])).toEqual({ days: 0, trades: 0, under15: 0, under30: 0, qc: null });
    // 同じ日の 2 回・日をまたいだ 1 回・保有中 1 回
    const c = propCounts([t(D, D + 60_000), t(D + 1, D + 70_000), t(D + D - 1000, 2 * D + 60_000), t(5 * D, null)]);
    expect(c).toMatchObject({ days: 3, trades: 3 });
  });
  it('短い決済と利益の偏り', () => {
    const c = propCounts([t(0, 10_000, 100), t(0, 20_000, 50), t(0, 60_000, 40), t(0, 60_000, -500)]);
    expect(c).toMatchObject({ under15: 1, under30: 2 });
    expect(c.qc).toBeCloseTo(0.9);
  });
});
