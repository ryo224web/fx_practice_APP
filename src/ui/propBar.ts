// プロップの口座（MT5 の Funded7 など）のプロジェクトだけ、チャートの上に出す帯。

import type { Mt5Account, PropRules } from '../trade/prop';
import { MIN_DAYS, MIN_TRADES, propCounts, propStatus, type PropCounts, type PropStatus, type PropTrade } from '../trade/prop';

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
  /** この口座の取引（日数・回数を数える） */
  trades: readonly PropTrade[];
  now: number;
  /** 今の、サーバー時刻の日の初め（届いた口座が今日のものか） */
  serverDay: number;
  /** ファイルの番号が登録と違うなど */
  error: string;
}

/** 「ルール」にマウスを乗せたときの一覧。済んだ・守れているものは ☑ */
function renderRules(p: PropBarInput, s: PropStatus, c: PropCounts): string {
  const { rules: r, account: a } = p;
  const li = (state: 'ok' | 'todo' | 'ng' | 'info', text: string, now = '') =>
    `<li class="${state}"><i>${{ ok: '☑', todo: '☐', ng: '✕', info: '・' }[state]}</i><span>${text}${now ? ` <b>${now}</b>` : ''}</span></li>`;
  const known = !!a;
  const phase = r.target <= 0 ? 'プロ口座' : r.target === 8 ? 'フェーズ 1' : r.target === 6 ? 'フェーズ 2' : '審査';
  const pct = (n: number) => (c.trades ? (n / c.trades) * 100 : 0);
  const done = r.target > 0 ? '合格に要るもの' : '出金に要るもの';
  return `<div class="prop-pop"><h4>${phase} — ${done}</h4><ul>${
    (r.target > 0 ? li(known && s.toTarget! <= 0 ? 'ok' : 'todo', `利益目標 +${r.target}%（${yen((r.initial * r.target) / 100)}）`, !known ? '' : s.toTarget! <= 0 ? '達成' : `あと ${yen(s.toTarget!)}`) : '') +
    li(c.days >= MIN_DAYS ? 'ok' : 'todo', `取引日数 ${MIN_DAYS} 日以上（建てたか決済した日）`, `${c.days} / ${MIN_DAYS}`) +
    li(c.trades >= MIN_TRADES ? 'ok' : 'todo', `取引回数 ${MIN_TRADES} 回以上（決済した数）`, `${c.trades} / ${MIN_TRADES}`)
  }</ul><h4>破ると失格</h4><ul>${
    li(!known ? 'info' : s.todayRoom > 0 || s.byTotal ? 'ok' : 'ng', `1 日の損失 ${r.daily}% まで（前日の終わりの残高から。含み損も入る。日本時間の朝 7 時、夏は 6 時に切り替わる）`) +
    li(!known ? 'info' : s.totalRoom > 0 ? 'ok' : 'ng', `全体の損失 ${r.total}% まで（${yen(r.initial * (1 - r.total / 100))} を下回ると失格。初期資金に固定）`) +
    li(s.expires > p.now ? 'ok' : 'ng', `${r.idleDays} 日続けて無取引にしない`, `期限 ${day(s.expires)}`)
  }</ul><h4>利益の取り消し・制限になるもの</h4><ul>${
    li(pct(c.under15) > 2 ? 'ng' : 'ok', '15 秒より短い決済は全体の 2% まで', `${c.under15} 回`) +
    li(pct(c.under30) > 3 ? 'ng' : 'ok', '30 秒より短い決済は全体の 3% まで', `${c.under30} 回`) +
    li(c.qc === null ? 'todo' : c.qc >= 0.9 ? 'ok' : 'ng', '利益の偏り:（2 番目 + 3 番目）÷ 1 番目 が 0.9 以上（出金・プロ昇格のとき）', c.qc === null ? '勝ち 3 回から' : c.qc.toFixed(2)) +
    li('info', '持っているポジションの合計リスクは 3% まで（プロ口座。審査も同じとされる）') +
    li('info', 'S/L は注文と同時に（30 秒以内に無いと ATR でリスクを計算される）') +
    li('info', 'ロットはいつもと同じくらいに。ナンピン・マーチン、ほかの人と同じ取引はしない')
  }</ul><h4>メモ</h4><ul>${
    li('info', 'GOLD のレバレッジ: 審査 50 倍・プロ口座 10 倍') +
    li('info', '出金は 7 日ごと・100 ドル以上・月 1 万ドルまで。利益の 80%') +
    li('info', '料金は 2 回目の出金（1 回目の 14 日後から）で返る')
  }</ul><p>MT5 から届いた取引で数えた目安です。正しくは Funded7 の画面と規約で。</p></div>`;
}

export function renderPropBar(p: PropBarInput): string {
  const badge = `<b class="prop-badge" title="MT5 の口座 ${esc(p.login)}。チャートの価格は TitanFX">${esc(p.label)}</b>`;
  const gear = '<button type="button" id="prop-set" title="決まり（損失・目標・日数）を変える">⚙</button>';
  const c = propCounts(p.trades);
  if (p.error) return `${badge}<span class="bad">${esc(p.error)}</span>${gear}`;
  const a = p.account;
  const item = (name: string, value: string, level = '', title = '') => `<span class="prop-item ${level}" title="${esc(title)}">${name} <b>${value}</b></span>`;
  // 口座がまだ届かなくても、失効の日は出す
  const s = propStatus(p.rules, a ?? { balance: p.rules.initial, equity: p.rules.initial, stopEquity: null, dayStart: p.rules.initial }, p.lastTrade, p.now, !!a && a.serverTime >= p.serverDay);
  const rules = `<span class="prop-rules" tabindex="0">ルール${renderRules(p, s, c)}</span>`;
  const need = item('日数', `${Math.min(c.days, MIN_DAYS)}/${MIN_DAYS}`, c.days >= MIN_DAYS ? 'good' : '', `取引した日 ${c.days} 日（建てたか決済した日。サーバー時刻）。${MIN_DAYS} 日以上要る`) +
    item('回数', `${Math.min(c.trades, MIN_TRADES)}/${MIN_TRADES}`, c.trades >= MIN_TRADES ? 'good' : '', `決済した取引 ${c.trades} 回。${MIN_TRADES} 回以上要る`);
  const left = Math.ceil((s.expires - p.now) / 86_400_000);
  const idle = item(
    s.lastTrade === null ? '購入から' : '最後の取引から',
    `${s.idle} 日`,
    left <= 3 ? 'bad' : left <= 7 ? 'warn' : '',
    `${p.rules.idleDays} 日取引が無いと失効。期限の目安は ${day(s.expires)}`,
  );
  const exp = `<span class="prop-sub">${left > 0 ? `失効 ${day(s.expires)}（あと ${left} 日）` : '失効の期限を過ぎています'}</span>`;
  if (!a) return `${badge}<span class="prop-sub">T580 の MT5 からまだ届いていません</span>${need}${idle}${exp}${rules}${gear}`;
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
    need +
    idle +
    exp +
    stale +
    rules +
    gear
  );
}
