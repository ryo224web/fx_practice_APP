// プロップの口座（MT5 の Funded7 など）のプロジェクトだけ、チャートの上に出す帯。

import type { Mt5Account, PropRules } from '../trade/prop';
import { propStatus } from '../trade/prop';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const yen = (v: number) => `${Math.trunc(v).toLocaleString('ja-JP')} 円`;
const day = (t: number) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', weekday: 'short' }).format(t);

export interface PropBarInput {
  label: string;
  login: string;
  rules: PropRules;
  /** EA から届いた口座。まだなら null */
  account: Mt5Account | null;
  lastTrade: number | null;
  now: number;
  /** 今の、サーバー時刻の日の初め（届いた口座が今日のものか） */
  serverDay: number;
  /** ファイルの番号が登録と違うなど */
  error: string;
}

export function renderPropBar(p: PropBarInput): string {
  const badge = `<b class="prop-badge" title="MT5 の口座 ${esc(p.login)}。チャートの価格は TitanFX">${esc(p.label)}</b>`;
  const gear = '<button type="button" id="prop-set" title="決まり（損失・目標・日数）を変える">⚙</button>';
  if (p.error) return `${badge}<span class="bad">${esc(p.error)}</span>${gear}`;
  const a = p.account;
  const item = (name: string, value: string, level = '', title = '') => `<span class="prop-item ${level}" title="${esc(title)}">${name} <b>${value}</b></span>`;
  // 口座がまだ届かなくても、失効の日は出す
  const s = propStatus(p.rules, a ?? { balance: p.rules.initial, equity: p.rules.initial, stopEquity: null, dayStart: p.rules.initial }, p.lastTrade, p.now, !!a && a.serverTime >= p.serverDay);
  const left = Math.ceil((s.expires - p.now) / 86_400_000);
  const idle = item(
    s.lastTrade === null ? '購入から' : '最後の取引から',
    `${s.idle} 日`,
    left <= 3 ? 'bad' : left <= 7 ? 'warn' : '',
    `${p.rules.idleDays} 日取引が無いと失効。期限の目安は ${day(s.expires)}`,
  );
  const exp = `<span class="prop-sub">${left > 0 ? `失効 ${day(s.expires)}（あと ${left} 日）` : '失効の期限を過ぎています'}</span>`;
  if (!a) return `${badge}<span class="prop-sub">T580 の MT5 からまだ届いていません</span>${idle}${exp}${gear}`;
  if (a.currency !== 'JPY') return `${badge}<span class="bad">口座の通貨が円ではありません（${esc(a.currency)}）</span>${gear}`;
  const lv = (v: number, of: number) => (v <= of * 0.2 ? 'bad' : v <= of * 0.5 ? 'warn' : '');
  const totalMax = (p.rules.initial * p.rules.total) / 100;
  const dayMax = (p.rules.initial * p.rules.daily) / 100;
  const open = a.equity !== a.balance || a.stopEquity === null || a.stopEquity !== a.balance;
  const ago = Math.max(0, Math.round((p.now - a.gmt) / 60_000));
  // EA は 10 分ごと（保有中は 1 分ごと）に書く
  const stale = ago >= 25 ? `<span class="prop-sub warn" title="T580 か MT5 が止まっている、または Dropbox が遅れているかもしれません。数字は ${ago} 分前のものです">⚠ ${ago >= 120 ? `${Math.round(ago / 60)} 時間` : `${ago} 分`}前の値</span>` : '';
  return (
    badge +
    item('残高', yen(a.balance)) +
    (open ? item('有効', yen(a.equity), '', '含み損益を入れた残高') : '') +
    item('失格まで', yen(s.totalRoom), lv(s.totalRoom, totalMax), `失格ライン ${yen(p.rules.initial * (1 - p.rules.total / 100))}（初期資金の −${p.rules.total}%）まで。含み損も入れる`) +
    item('今日あと', yen(s.todayRoom), lv(s.todayRoom, dayMax), s.byTotal ? '1 日の損失より、全体の失格ラインの方が近い' : `今日（サーバー時刻）の初めの残高の −${p.rules.daily}% まで。含み損も入れる`) +
    (open ? (s.afterStops === null ? item('全部 S/L なら', 'S/L の無いポジションがあります', 'bad') : item('全部 S/L なら', `今日あと ${yen(s.afterStops)}`, s.afterStops <= 0 ? 'bad' : '', '今のポジションが全部 S/L で終わったときに残る額（滑りは入らない）')) : '') +
    (s.toTarget === null ? '' : s.toTarget <= 0 ? item('目標', '届きました', 'good') : item('目標まで', yen(s.toTarget), '', `+${p.rules.target}%。決済した残高で数える`)) +
    idle +
    exp +
    stale +
    gear
  );
}
