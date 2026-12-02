import { describe, expect, it } from 'vitest';
import type { Account } from '../src/trade/account';
import { renderHistory, type HistorySort } from '../src/ui/terminal';

const tr = (ticket: number, profit: number, closeTime: number) => ({
  kind: 'trade' as const, ticket, symbol: 'xauusd', side: 'buy' as const, lots: 1, openTime: closeTime - 1, openPrice: 1, sl: null, tp: null, closeTime, closePrice: 1, profit, reason: 'manual' as const, comment: '',
});
const account = { balance: 0, history: [{ kind: 'balance', ticket: 1, time: 0, amount: 100, comment: 'Deposit' }, tr(2, 50, 10), tr(3, -80, 20), tr(4, 70, 30), tr(5, -10, 40)] } as unknown as Account;
const order = (historySort: HistorySort) =>
  [...renderHistory({ account, feed: null as never, index: 0, digits: 2, time: String, historySort }).matchAll(/<tr[^>]*>\s*<td>(\d+)<\/td>/g)].map((m) => Number(m[1]));

describe('口座履歴の並べ方', () => {
  it('時刻順・負けが上・勝ちが上（入金は下）', () => {
    expect(order('time')).toEqual([1, 2, 3, 4, 5]);
    expect(order('loss')).toEqual([3, 5, 2, 4, 1]);
    expect(order('win')).toEqual([4, 2, 5, 3, 1]);
  });
});
