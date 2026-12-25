import { snapRci } from './chart/rciAlerts';
import { type CandlestickData, type Time, type UTCTimestamp } from 'lightweight-charts';
import { commandIndex, KEY_COMMANDS, keyLabel, keyOf, resolveKeymap } from './ui/keys';
import { defaultLineWidth, DEFAULT_PALETTE, DEFAULT_TF_COLORS, DRAWING_LABELS, FIBO_EXP_LEVELS, FIBO_LEVELS, levelsFromPercents, type Drawing, type DrawingKind, type LineKind } from './chart/drawings';
import { DEFAULT_INDICATORS, normalizeIndicators, type IndicatorConfig, type ZigzagMode } from './chart/indicators';
import { ChartPane, DEFAULT_COUNTDOWN, type CountdownStyle, type PaneHost } from './chart/pane';
import { type ArrowRef, type LineEdit, type OrderPreview } from './chart/trades';
import { aggregateWithIndex, mergeBars, TIMEFRAMES, type Aggregated, type Bar, type Timeframe } from './core/candles';
import { formatMoney, formatPrice, formatTime, formatTimeWithWeekday, fromLocalInput, toLocalInput } from './core/format';
import { sampleM1 } from './core/sample';
import { DEFAULT_SPREAD_PIPS, symbolSpec, type SymbolSpec } from './core/symbols';
import { DEFAULT_SERVER_RULE, serverOffsetMinutes, serverToUtc, toDisplay, type DisplayZone } from './core/time';
import { loadManifest, loadMonths, type Manifest } from './data/store';
import { buildMt4Account } from './mt4/account';
import { applyTemplate, deleteTemplate, loadTemplates, pickTemplate, saveTemplate, setDefaultTemplate, type ChartTemplate } from './templates';
import { detectOffsetHours, matchTrade, parseHistoryFile, type Mt4Trade, type PriceLookup } from './mt4/history';
import { MarketData } from './replay/market';
import { parseMt5Account, type Mt5Account } from './trade/prop';
import { renderPropBar } from './ui/propBar';
import {
  createProject,
  currentMeta,
  deleteProject,
  exportProject,
  flushSave,
  importProject,
  initStore,
  listProjects,
  loadState,
  renameProject,
  setProjectFolder,
  moveProjectBefore,
  createFolder,
  renameFolder,
  deleteFolder,
  listFolders,
  saveState,
  storeInfo,
  setConflictHandler,
  setUnreadableHandler,
  remoteChanged,
  switchProject,
  type AppState,
  type ProjectMeta,
  type EasyOrderState,
  type Layout,
  type PaneState,
  type TestState,
} from './state';
import { Account, type Action, type FillEvent, type NewAction, type PendingType, type PriceFeed, type Side } from './trade/account';
import { checkpointAtOrBefore, ledgerMatches, restoreAccount, Runner } from './trade/ledger';
import { lossAt, lotsForRisk } from './trade/risk';
import { ALL_HOURS, analyze, excursionOf, inHours, isAllHours, rMultiple, tradesCsv, type Analysis, type HourRange, type TradeRecord } from './trade/analysis';
import { renderHistory, renderMt4, renderTrade, type Mt4Row, type TerminalTab } from './ui/terminal';
import { quickSummary, REPORT_CSS, reportBody, reportHtml } from './ui/report';
import { loadAppSettings, saveAppSettings } from './appSettings';
import { notebookFrom, setupQuickNotes, type NoteBook } from './ui/quickNotes';
import { DEFAULT_RCI_ZONE, type RciZoneConfig } from './chart/rciZone';
import { fireAlert } from './ui/alerts';
import { rciAt } from './indicators/calc';
import { DEFAULT_RCI_MONITOR, MONITOR_TFS, newRciCache, rciDir, setupRciMonitor, type RciCache, type RciDir, type RciMonitorConfig } from './ui/rciMonitor';
import { simulateTp, summarizeTp, TP_MULTIPLES, type TpSimRow } from './trade/tpSim';
import { DEFAULT_LOSS_REASONS, DEFAULT_WIN_REASONS, isWin, missingReasons, newReasonId, tallyByName, tallyReasons, type LossReason } from './trade/lossReasons';
import { initSymbolMenu, orderSymbols, placeRightColumn } from './ui/symbolMenu';
import { openTagPicker } from './ui/tagPicker';
import './style.css';

// 成績レポートの見た目（書き出すファイルと同じものを画面にも使う）
document.head.append(Object.assign(document.createElement('style'), { textContent: REPORT_CSS }));

const rule = DEFAULT_SERVER_RULE;
/** 再生速度（1 秒に進む 1 分足の本数） */
/**
 * 再生の速さ（1 秒に、今のチャートの時間足で何本進むか）。時間足を変えても見た目の速さは同じ
 * （以前は「1 秒に何分」で、H1 でちょうどよい速さのまま M1 にすると跳びとびになった。2026-10-23）
 */
const SPEEDS = [0.5, 1, 2, 3, 5, 8, 12, 20, 40];
const DEFAULT_BALANCE = 1_000_000;
const DEFAULT_LEVERAGE = 500;
const DAY_BARS = 1440;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const statusEl = $('#status');
const symbolEl = $<HTMLSelectElement>('#symbol');
/** 銘柄のボタンと一覧（並びはドラッグで変える。2 列で、右の列は共通の設定の symbolRight。並びは symbolOrder） */
const symbolMenu = initSymbolMenu(symbolEl, {
  onPick: (symbol) => void changeSymbol(symbol).finally(symbolMenu.refresh),
  onReorder: (order, right) => void saveAppSettings({ symbolOrder: order, symbolRight: right }),
});
const clockEl = $('#clock');
const playBtn = $<HTMLButtonElement>('#play');
const speedEl = $<HTMLInputElement>('#speed');
const lotsEl = $<HTMLInputElement>('#lots');
const termBody = $('#terminal-body');
const ctxMenu = $('#ctx-menu');

// ---------------- チャート（画面を分けて最大 4 枚） ----------------
const chartsEl = $('#charts');
let panes: ChartPane[] = [];
let active: ChartPane;
/** マウスが乗っているチャート（連動のときは、このチャートの動きにほかを合わせる） */
let leader: ChartPane | null = null;
/** 十字線を出しているか（真ん中のボタンで切り替える。全部のチャートで同じ） */
let crosshairOn = false;

function setCrosshair(on: boolean) {
  crosshairOn = on;
  for (const p of panes) p.setCrosshair(on);
}

/** 表示しているチャート */
function visiblePanes(): ChartPane[] {
  return panes.filter((p) => !p.el.hidden);
}

const LAYOUT_PANES: Record<Layout, number> = { '1': 1, '2h': 2, '2v': 2, '3l': 3, '4': 4 };
const DEFAULT_PANE_TFS: Timeframe[] = ['M15', 'H4', 'H1', 'M5'];

// ---------------- 状態 ----------------
let state: AppState;
let manifest: Manifest | null = null;
let md: MarketData;
let usd: MarketData | null = null;
let spec: SymbolSpec;
let account: Account;
/** 最後に見えている 1 分足の添字 */
let cursor = 0;
let playing = false;
/** ライブ（最新の足まで進み、新しい足が届くたびに自動で進む）。プロジェクトには保存しない */
let live = false;
/** ライブ: MT4 から直接届いた、できかけの 1 分足（チャートに見せるだけ） */
let liveBar: Bar | null = null;
/** liveBar の銘柄（銘柄を切り替えた直後に、前の銘柄の足を出さないように） */
let liveBarSym = '';
let dataVersion = 0;
/** まとめた足（getAgg）を作り直す版。dataVersion が変わったときと、新しい足を後ろに足しただけのとき（dataAppended）に上がる */
let aggVersion = 0;
const aggCache = new Map<
  Timeframe,
  { agg: Aggregated; times: number[]; closes: Float64Array; chartTimes: Time[]; version: number }
>();
let loadingEarlier = false;
let loadingLater = false;
let lastTerminalRender = 0;
/** 最後にターミナルに入れた中身（同じなら作り直さない） */
let lastTerminalHtml = '';

const feed: PriceFeed = {
  get bid() {
    return md.bid;
  },
  get ask() {
    return md.ask;
  },
  jpyRate,
};

function jpyRate(i: number): number {
  if (spec.quote === 'JPY') return 1;
  if (!usd || usd.bid.length === 0) return NaN;
  const j = usd.indexAtOrBefore(md.bid[i].t);
  // その時点の USDJPY が無い（3 日以上前の値しか無い）ときは、古い値で換算しない
  if (j < 0 || md.bid[i].t - usd.bid[j].t > 3 * 86_400_000) return NaN;
  const usdjpy = usd.bid[j].c;
  if (spec.quote === 'USD') return usdjpy;
  if (spec.name.startsWith('USD')) return usdjpy / md.bid[i].c;
  return NaN;
}

function test(): TestState {
  return state.test!;
}

function defaultState(): AppState {
  return {
    version: 1,
    symbol: 'usdjpy',
    tf: 'M15',
    zone: 'jst',
    cursor: 0,
    speed: 3,
    pauseOnFill: true,
    lots: 0.1,
    terminalTab: 'trade',
    terminalHeight: 220,
    test: null,
    drawings: {},
    layout: '1',
    panes: DEFAULT_PANE_TFS.map((tf) => ({ tf })),
    indicatorSets: Object.fromEntries(Object.keys(TIMEFRAMES).map((tf) => [tf, structuredClone(DEFAULT_INDICATORS)])),
    activePane: 0,
    easyOrder: DEFAULT_EO,
    mt4: null,
  };
}

const DEFAULT_EO: EasyOrderState = { open: false, mode: 'market', risk: 1, riskUnit: 'pct', entry: null, sl: null, tp: null };

/**
 * 以前の保存を今の形に移す。
 * - チャート 1 枚 → チャート 4 枚分の設定
 * - チャートごとのインジケーター → 時間足ごとのインジケーター（そのチャートの時間足の設定にする。無い時間足は 1 枚目の設定）
 */
function migratePanes() {
  if (state.panes?.length !== 4) {
    state.panes = DEFAULT_PANE_TFS.map((tf, i) => ({ tf: i === 0 ? state.tf : tf, indicators: i === 0 ? state.indicators : undefined }));
    state.layout ??= '1';
    state.activePane = 0;
  }
  if (!state.indicatorSets) {
    const sets: Record<string, IndicatorConfig> = {};
    for (const ps of state.panes) if (ps.indicators && !sets[ps.tf]) sets[ps.tf] = ps.indicators;
    const base = state.panes[0].indicators ?? state.indicators ?? DEFAULT_INDICATORS;
    for (const tf of Object.keys(TIMEFRAMES)) sets[tf] ??= structuredClone(base);
    state.indicatorSets = sets;
  }
  for (const ps of state.panes) delete ps.indicators;
}

/** その時間足のインジケーターの設定 */
function indicatorsFor(tf: Timeframe): IndicatorConfig {
  const sets = (state.indicatorSets ??= {});
  return (sets[tf] = normalizeIndicators(sets[tf] ?? structuredClone(DEFAULT_INDICATORS)));
}

/** 起動時用: 並べ方を反映する（描画はこの後でまとめて行う） */
function setLayoutQuiet(layout: Layout) {
  state.layout = layout;
  chartsEl.className = `layout-${layout}`;
  const n = LAYOUT_PANES[layout];
  panes.forEach((p, i) => (p.el.hidden = i >= n));
  if (active.el.hidden) active = panes[0];
  for (const x of panes) x.setActive(x === active && n > 1);
  $<HTMLSelectElement>('#layout').value = layout;
  syncTfButtons();
}

function eo(): EasyOrderState {
  return (state.easyOrder ??= { ...DEFAULT_EO });
}

function save(now = false) {
  // 計算結果（月ごとの区切り）も残す。開き直したときに、検証の最初から計算し直さなくて済む
  if (state.test && runner) state.test.ledger = runner.ledger(state.test.baseline.time);
  // プロジェクトを切り替えて読み直す間は書かない（切り替え先を上書きしないように）
  if (!leaving) saveState(state, now);
}

// ---------------- データ ----------------
async function openSymbol(symbol: string, around: number | null) {
  if (manifest && manifest.symbols[symbol]) {
    const info = manifest.symbols[symbol];
    md = new MarketData(symbol, info.digits, info.months);
    if (around === null) await md.loadRange(Math.max(0, info.months.length - 3), info.months.length - 1);
    else await md.loadAround(around, 2, 1);
  } else {
    md = MarketData.fromBars('sample', 3, sampleM1(Date.UTC(2026, 9, 4, 21), 14 * DAY_BARS), 0.003);
  }
  spec = symbolSpec(md.symbol === 'sample' ? 'usdjpy' : md.symbol, md.digits);
  usd = null;
  await syncUsd();
  dataChanged();
  applySpread();
  const list = (state.drawings[md.symbol] ??= []);
  const shown = withAlerts(list);
  for (const p of panes) {
    p.setDigits(md.digits);
    p.drawings.setDrawings(shown);
  }
  // 銘柄が変わったら、図形の取り消しの記録も最初から
  resetDrawingHistory();
  // 読み込み済みの MT4 履歴に、この銘柄の取引があれば時刻のずれを判定する（まだなら）
  if (state.mt4) await detectMt4ForSymbol();
}

/**
 * 今の検証のスプレッドを価格データに入れる。固定スプレッドの検証なら Ask = Bid + スプレッド、
 * 固定スプレッドを決める前に始めた検証なら、データの Ask（欠けは推定）
 */
function applySpread() {
  const pips = state.test?.spreadPips?.[md.symbol];
  md.setFixedSpread(pips === undefined ? null : Number((pips * spec.pip).toFixed(md.digits + 1)));
}

/** 円に換算するために USDJPY を同じ期間だけ読み込む */
async function syncUsd() {
  if (!manifest || spec.quote === 'JPY' || md.symbol === 'usdjpy' || !manifest.symbols.usdjpy) return;
  usd ??= new MarketData('usdjpy', manifest.symbols.usdjpy.digits, manifest.symbols.usdjpy.months);
  const months = md.loadedMonths;
  const from = usd.months.findIndex((m) => m >= months[0]);
  let to = usd.months.findLastIndex((m) => m <= months[months.length - 1]);
  if (from < 0 || to < 0) return;
  if (to < from) to = from;
  // 同じ月だけを持つ（長い検証で USDJPY のデータが増え続けないように）
  await usd.setWindow(from, to);
}

/** 読み込んだ範囲が変わった・表示時刻を変えたときに呼ぶ */
function dataChanged() {
  dataVersion++;
  aggVersion++;
  aggCache.clear();
  if (state.cursor) cursor = Math.max(0, md.indexAtOrBefore(state.cursor));
}

/**
 * MT4 から新しい足が後ろに足されただけのとき（持っている足の添字は変わらない）。まとめた足は作り直すが、
 * チャートは描き直さない（dataVersion は上げない）。1 分ごとに足が届くたびに全部描き直していて、検証中に
 * 画面が一瞬止まり、拡大率や見ている場所が変わって「勝手に読み直した」ように見えた（2026-12-08）
 */
function dataAppended() {
  aggVersion++;
  aggCache.clear();
}

function getAgg(tf: Timeframe) {
  let c = aggCache.get(tf);
  if (!c || c.version !== aggVersion) {
    const agg = peek ? aggregateWithIndex(peek.bid, tf, rule) : withHistory(aggregateWithIndex(md.bid, tf, rule), tf);
    // チャート用の形（CandlestickData）は描く分だけその都度作る（全部の足の分を持つとメモリを食うため）
    c = {
      agg,
      times: agg.bars.map((b) => b.t),
      closes: Float64Array.from(agg.bars, (b) => b.c),
      chartTimes: agg.bars.map((b) => (toDisplay(b.t, state.zone, rule) / 1000) as UTCTimestamp),
      version: aggVersion,
    };
    aggCache.set(tf, c);
  }
  return c;
}

function toChart(b: Bar): CandlestickData {
  return { time: (toDisplay(b.t, state.zone, rule) / 1000) as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c };
}

/** 昇順の配列で、v 以下の最後の位置 */
function lastLE(arr: readonly number[], v: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}


/** 仮想の取引をまだしていない（開始時刻を動かしてよい） */
function isPristine(): boolean {
  const t = test();
  return t.actions.length === 0 && t.baseline.history.every((h) => h.kind === 'balance');
}

// ---------------- 口座 ----------------
// 口座は Runner（src/trade/ledger.ts）が 1 分足を順に処理して作る。月の変わり目ごとに区切りを残すので、
// 巻き戻し・開き直しは手前の区切りから計算し直せる（10 年の検証でも速い）。

/** 読み込んでおく月の上限。長い検証でも、今の時刻の辺りだけを持つ（メモリが増えないように） */
const MAX_MONTHS = 30;

let runner: Runner | null = null;
/** 日時の移動・巻き戻しの計算中（その間は再生やキー操作を受け付けない） */
let traveling = false;

const settingsOf = () => ({ leverage: test().leverage });

/** 検証の出発点から口座を作り直す（出発点の足が読み込んである前提。新しい検証・銘柄の切り替えのとき） */
function freshRunner() {
  const t = test();
  runner = new Runner(new Account(spec, settingsOf(), t.baseline), t.actions.slice().sort((a, b) => a.t - b.t), [], true);
  t.actions = runner.actions;
  account = runner.account;
  const i = md.indexAtOrBefore(t.baseline.time);
  runner.run(feed, Math.max(0, i), cursor);
}

/**
 * 価格データを fromT〜toT（UTC）の月が入るように読み込む（1 か月先まで）。
 * 上限（MAX_MONTHS）を超えるときは、fromT から上限まで（続きは呼び出し側が順に読む）
 */
async function ensureWindow(fromT: number, toT: number, exact = false) {
  if (!manifest || !md.months.length) return;
  let lo = md.monthIndexOf(fromT);
  let hi = Math.min(md.months.length - 1, md.monthIndexOf(toT) + 1);
  if (hi - lo + 1 > MAX_MONTHS) hi = lo + MAX_MONTHS - 1;
  const [curLo, curHi] = md.windowRange;
  if (!exact && curLo >= 0 && lo >= curLo && hi <= curHi) return;
  if (exact && lo === curLo && hi === curHi) return;
  // 今の範囲とつなげて上限に収まるなら残す（戻ったときに読み直さなくて済む）。収まらなければ入れ替える。
  // exact のときは、ちょうどその範囲にする（長い移動の後に、要らない月を捨ててメモリを空ける）
  if (!exact && curLo >= 0 && Math.max(hi, curHi) - Math.min(lo, curLo) + 1 <= MAX_MONTHS) {
    lo = Math.min(lo, curLo);
    hi = Math.max(hi, curHi);
  }
  statusEl.textContent = `${md.symbol.toUpperCase()} ${md.months[lo]}〜${md.months[hi]} を読み込み中…`;
  await md.setWindow(lo, hi);
  await syncUsd();
  dataChanged();
}

/**
 * 時刻 time（UTC）の時点へ移る（日時への移動・巻き戻し・開き直し）。
 * - 戻るときは、time より後の操作を消し、手前の区切りから計算し直す
 * - 進むときは、途中の約定も計算する（価格データは上限ずつ読みながら進むので、何年先でもメモリは増えない）
 * keepView なら、見ている場所と拡大率を変えない（1 本戻るとき。日時への移動などは、移った時刻を右端に出す）
 */
async function travel(time: number, keepView = false, fromLive = false) {
  if (traveling) return;
  traveling = true;
  if (!fromLive) setLive(false);
  clearTradeHighlight();
  setPlaying(false);
  try {
    const t = test();
    if (time < t.baseline.time) {
      if (!isPristine()) {
        toast('取引した後は、検証を始めた時刻より前には戻れません（新しい検証で始め直せます）');
        time = t.baseline.time;
      } else {
        // まだ何も取引していなければ、検証の開始時刻ごと前へずらす
        await ensureWindow(time - 31 * 86_400_000, time);
        const i = Math.max(0, md.indexAtOrBefore(time));
        t.baseline.time = t.startTime = md.bid[i].t;
        for (const h of t.baseline.history) if (h.kind === 'balance') h.time = t.startTime;
        state.cursor = t.baseline.time;
        cursor = i;
        freshRunner();
        afterTravel(keepView);
        return;
      }
    }
    if (!runner || time < runner.account.time) {
      // 手前の区切り（無ければ検証の出発点）から作り直す。区切りは、計算中ならその結果、開き直しなら保存したもの
      const saved = ledgerMatches(t.ledger, t.baseline.time, t.actions) ? t.ledger : null;
      const cps = runner ? runner.checkpoints : (saved?.checkpoints ?? []);
      const history = runner ? runner.account.history : (saved?.history ?? []);
      // 1 時間ごとの区切り（計算中の runner が覚えている分）があれば、月の区切りより近い方から
      const fine = runner ? runner.fine : [];
      const cpMonth = checkpointAtOrBefore(cps, time);
      const cpFine = checkpointAtOrBefore(fine, time);
      const cp = cpFine && (!cpMonth || cpFine.time > cpMonth.time) ? cpFine : cpMonth;
      const usable = cp && cp.time >= t.baseline.time ? cp : null;
      const actions = t.actions.filter((a) => a.t <= time).sort((a, b) => a.t - b.t);
      runner = new Runner(
        restoreAccount(spec, settingsOf(), t.baseline, history, usable),
        actions,
        cps.filter((c) => usable && c.time <= usable.time),
        !usable,
        fine.filter((c) => usable && c.time <= usable.time),
      );
      t.actions = runner.actions;
      account = runner.account;
    }
    // 価格データを（上限の月数ずつ）読みながら time まで進める
    for (let stuck = 0; ; ) {
      await ensureWindow(runner.account.time, time);
      const before = runner.account.time;
      const to = md.indexAtOrBefore(time);
      if (to >= 0) runner.run(feed, Math.max(0, md.indexAtOrBefore(runner.account.time)), to);
      if (md.bid[md.bid.length - 1].t >= time || !md.hasLater) break;
      // 進まないとき（データの抜けなど）に止まらなくならないように
      if (runner.account.time === before && ++stuck > 2) break;
      statusEl.textContent = `計算中… ${new Date(runner.account.time).toISOString().slice(0, 7)}`;
    }
    // 表示用に、今の時刻の辺り（2 か月前〜1 か月先）だけにする。インジケーターに要る分は後で足す
    await ensureWindow(time - 62 * 86_400_000, time, true);
    cursor = Math.max(0, md.indexAtOrBefore(Math.min(time, runner.account.time)));
    state.cursor = md.bid[cursor].t;
    afterTravel(keepView);
  } finally {
    traveling = false;
    // 計算している間に押された「1 本戻る」は、まとめて 1 回で戻る（捨てると、押しっぱなしで戻る速さがばらついた）
    if (queuedBack > 0) requestAnimationFrame(flushBack);
  }
}

function afterTravel(keepView = false) {
  // 見ている場所を保つときは、右端の時刻と足の幅で戻す（最新を見ていれば、戻した後の最新）。
  // 価格データが変わっていなければ、全部は渡し直さない（1 本戻るときは後ろの足を外すだけ。ChartPane.render）
  renderChart(!keepView, keepView);
  if (!keepView) scrollToNow();
  refresh();
  updateStatus();
  void ensureIndicatorHistory();
}

/** 今の足で操作する（操作の記録に残す） */
function record(action: Action) {
  runner!.record(action);
  test().actions = runner!.actions;
}

function act(a: NewAction): boolean {
  exitPeek();
  if (mt4Mode()) {
    toast(`この検証の口座は ${mt4Name()} の取引です（自分では注文できません。練習するときは別のプロジェクトで「新しい検証」を始めてください）`);
    return false;
  }
  const action = { ...a, t: md.bid[cursor].t } as Action;
  const err = account.apply(feed, cursor, action);
  if (err) {
    toast(err);
    return false;
  }
  record(action);
  refresh();
  return true;
}

function notifyFills(events: FillEvent[]) {
  const msgs = events.map((e) => {
    if (e.kind === 'open') return `#${e.ticket} が約定しました`;
    const h = account.history.findLast((x) => x.kind === 'trade' && x.ticket === e.ticket);
    const pl = h && h.kind === 'trade' ? `（${formatMoney(h.profit)} 円）` : '';
    return `#${e.ticket} が ${e.kind === 'sl' ? 'S/L' : 'T/P'} で決済されました${pl}`;
  });
  toast(msgs.join(' / '));
}

// ---------------- 時間を進める・戻す ----------------
/**
 * target 番目の 1 分足まで動く。約定で止まったら true。pause=false なら途中の約定で止まらない（日時への移動など）。
 * fromLive: ライブで新しい足が届いて進むとき（見ている過去の取引・縦線はそのまま。外すと 1 分ごとに今の時刻へ戻されてしまう）
 */
function goTo(target: number, pause = true, fromLive = false): boolean {
  if (traveling || !runner) return false;
  // リプレイの時刻が動いたら、行のダブルクリックで指定した取引（縦線）は外す（スクショに古い注文番号が付かないように）
  if (target !== cursor && !fromLive) clearTradeHighlight();
  if (target < cursor) {
    setLive(false);
    // 戻るときは、手前の区切りから計算し直す（データの読み込みが要ることもあるので非同期）
    const i = Math.max(0, target);
    // 1 本・1 分戻るときは、拡大率も見ている場所もそのまま（進むときと同じ）
    void travel(target < 0 ? md.bid[0].t - 60_000 : md.bid[i].t, true);
    return false;
  }
  target = Math.min(md.bid.length - 1, target);
  let stopped = false;
  if (target > cursor) {
    // 約定・決済や、MT4 の記録のエントリー・決済があった足で止める（「約定したら一時停止」のとき）
    cursor = runner.run(feed, cursor + 1, target, (ev, i) => {
      if (!pause) return false;
      const mt4 = mt4EventsIn(md.bid[i].t);
      if (ev.length) notifyFills(ev);
      if (mt4.length) toast(mt4.join(' / '));
      // ライブでは知らせるだけで止まらない（止まると、ライブの印のまま途中で置いていかれた。2026-12-01）
      const hit = !live && (ev.length > 0 || mt4.length > 0) && state.pauseOnFill;
      if (hit) stopped = true;
      return hit;
    });
  }
  state.cursor = md.bid[cursor].t;
  refresh();
  maybeLoadLater();
  return stopped;
}

/** 戻る計算をしている間に押された「1 本戻る」の回数（終わったら flushBack でまとめて戻る） */
let queuedBack = 0;

function flushBack() {
  if (traveling || queuedBack <= 0) return;
  const n = queuedBack;
  queuedBack = 0;
  backBars(n);
}

/** 今の時間足で n 本戻る */
function backBars(n: number) {
  const { agg } = getAgg(active.tf);
  const k = lastLE(agg.starts, cursor);
  const endOf = (j: number) => (j + 1 < agg.starts.length ? agg.starts[j + 1] - 1 : md.bid.length - 1);
  goTo(k > 0 ? endOf(Math.max(0, k - n)) : cursor);
}

/** 今の時間足で 1 本進む（作りかけの足なら、その足の終わりまで） */
function stepBar(dir: 1 | -1) {
  if (keptLive()) return;
  exitPeek();
  if (dir < 0) {
    if (traveling) queuedBack++;
    else backBars(1);
    return;
  }
  queuedBack = 0;
  const { agg } = getAgg(active.tf);
  const k = lastLE(agg.starts, cursor);
  const endOf = (j: number) => (j + 1 < agg.starts.length ? agg.starts[j + 1] - 1 : md.bid.length - 1);
  goTo(cursor < endOf(k) ? endOf(k) : endOf(k + 1));
}

function togglePlay() {
  if (keptLive()) return;
  setPlaying(!playing);
}

/** 1 分進む・戻る */
function stepMin(dir: 1 | -1) {
  if (keptLive()) return;
  goTo(cursor + dir);
}

function setPlaying(on: boolean) {
  if (on) {
    setLive(false);
    exitPeek();
  }
  playing = on;
  playBtn.textContent = on ? '❚❚' : '▶';
  playBtn.setAttribute('aria-pressed', String(on));
  if (on) {
    let last = 0;
    let acc = 0;
    const frame = (ts: number) => {
      if (!playing) return;
      const dt = last ? Math.min(ts - last, 1000) : 0;
      last = ts;
      acc += (dt / 1000) * SPEEDS[state.speed];
      const n = Math.min(Math.floor(acc), 500);
      if (n > 0) {
        acc -= n;
        const atEnd = cursor >= md.bid.length - 1;
        if (atEnd && !md.hasLater && !loadingLater) {
          setPlaying(false);
          toast('データの最後に着きました');
          return;
        }
        // 今のチャートの時間足で n 本先（足の終わり）まで進む。作りかけの足は、その足の終わりまでを 1 本と数える
        const { agg } = getAgg(active.tf);
        const k = lastLE(agg.starts, cursor);
        const endOf = (j: number) => (j + 1 < agg.starts.length ? agg.starts[j + 1] - 1 : md.bid.length - 1);
        const target = cursor < endOf(k) ? endOf(k + n - 1) : endOf(k + n);
        if (goTo(target)) {
          setPlaying(false);
          return;
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  } else if (account) {
    renderTerminal(true);
    save(true);
  }
}

// ---------------- アラート（ライブの間だけ。2026-11-26） ----------------
// 水平線の 🔔: 直接届いた価格（Bid）が線をまたいだら（線ちょうども）鳴らし、その線のアラートを外す（MT4 と同じく 1 回だけ）。
// RCI の 0 付近: 「RCI の 0 付近を背景で知らせる」の時間足の RCI が、今の価格で ±の内側に入ったら鳴らす（同じ足では 1 回だけ）。
// どちらも、ライブを始めた直後の 1 回目の価格では鳴らさない（入っている・越えているのは前から）。
let alertState: { sym: string; rciIn: boolean | null; rciBar: number } | null = null;

// ---- 価格のアラート（全部のプロジェクト・全部の銘柄で共通。2026-11-27）----
// 開発サーバーが T580 から届く全銘柄の価格で見張り、届いたら Mac の通知を出して外す（server/priceAlerts.ts）。
// FP はアラートを「今の銘柄のチャートの、アラートの付いた水平線」として出し、置く・動かす・消すたびにその銘柄の一覧を送る。
// どのプロジェクトを開いていても、ライブでなくても鳴る（FX Practice を開いている＝開発サーバーが動いている間）
type PriceAlert = { id: string; sym: string; p: number; t: number; tf?: string; created?: number; rci?: { period: number; inside?: boolean } };
let priceAlerts: PriceAlert[] = [];
let alertsLoaded = false;
const isAlertLine = (d: Drawing) => d.kind === 'hline' && !!d.alert;

function alertDrawings(sym: string): Drawing[] {
  return priceAlerts
    .filter((a) => a.sym === sym && !a.rci)
    .map((a) => ({ id: a.id, kind: 'hline' as const, alert: true, points: [{ t: a.t, p: a.p }], color: '#e5a50a', tf: a.tf, created: a.created }));
}

/** チャートに渡す図形: プロジェクトの図形 + 今の銘柄の共通のアラート */
function withAlerts(list: Drawing[]): Drawing[] {
  return [...list.filter((d) => !isAlertLine(d)), ...alertDrawings(md.symbol)];
}

const alertKey = (list: { id: string; p: number }[]) => JSON.stringify(list.map((a) => [a.id, a.p]).sort());
const lineKey = (list: Drawing[]) => alertKey(list.filter(isAlertLine).map((d) => ({ id: d.id, p: d.points[0].p })));

function putAlerts(sym: string, list: PriceAlert[], kind: 'price' | 'rci' = 'price') {
  void fetch(`/api/alerts/${sym}${kind === 'rci' ? '?kind=rci' : ''}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alerts: list }) }).catch(() =>
    toast('アラートを保存できませんでした（開発サーバーに届きません）'),
  );
}

/** チャートで置く・動かす・消したアラートを、開発サーバーへ送る（変わっていなければ送らない） */
function syncAlertsFrom(all: Drawing[]) {
  if (!alertsLoaded) return;
  const mine = all.filter(isAlertLine).map((d) => ({ id: d.id, sym: md.symbol, p: d.points[0].p, t: d.points[0].t, tf: d.tf, created: d.created }));
  if (alertKey(mine) === alertKey(priceAlerts.filter((a) => a.sym === md.symbol && !a.rci))) return;
  priceAlerts = [...priceAlerts.filter((a) => a.sym !== md.symbol || a.rci), ...mine];
  putAlerts(md.symbol, mine);
}

/** 共通のアラートが変わったら（ほかの画面で置いた・鳴って外れた）、チャートの線を合わせる */
function showAlertsOnCharts() {
  const cur = panes[0]?.drawings.drawings;
  if (!cur) return;
  const next = withAlerts(cur);
  if (lineKey(cur) === lineKey(next)) return;
  for (const p of panes) {
    p.drawings.drawings = next;
    p.drawings.refresh();
  }
}

// ---- RCI のアラート（RCI の欄で右クリックして置く。2026-11-30）----
// 価格のアラートと同じ所（開発サーバーの alerts.json）に持ち、置いた銘柄・時間足・期間の RCI を開発サーバーが見張る
const rciAlertsOf = (sym: string) => priceAlerts.filter((a) => a.sym === sym && a.rci);
const showRciAlerts = () => panes.forEach((p) => p.indicators.rciOverlays.forEach((o) => o.refresh()));

function setRciAlerts(list: PriceAlert[], send = true) {
  const sym = md.symbol;
  priceAlerts = [...priceAlerts.filter((a) => a.sym !== sym || !a.rci), ...list];
  showRciAlerts();
  if (send) putAlerts(sym, list, 'rci');
}

/** 置く値。内側のアラートは ± の幅なので 1 以上 */
const rciLevel = (v: number, inside?: boolean) => (inside ? Math.max(1, Math.abs(snapRci(v))) : snapRci(v));

function setupRciPane(p: ChartPane) {
  // 価格データを読み終える前にチャートが描かれることがあるので、md が無ければ何も出さない
  p.indicators.rciAlerts = () =>
    !md
      ? []
      : rciAlertsOf(md.symbol)
          .filter((a) => a.tf === p.tf)
          .map((a) => ({ id: a.id, period: a.rci!.period, level: a.p, inside: !!a.rci!.inside }));
  p.onRciContext = (e, v, lines) => {
    if (!alertsLoaded) return toast('アラートの一覧を読めていません（開発サーバーに届きません）');
    const sym = md.symbol;
    const add = (period: number, inside: boolean) => {
      if (md.symbol !== sym) return;
      const a: PriceAlert = { id: crypto.randomUUID(), sym, p: rciLevel(v, inside), t: md.bid[cursor].t, tf: p.tf, created: Date.now(), rci: { period, ...(inside ? { inside } : {}) } };
      setRciAlerts([...rciAlertsOf(sym), a]);
    };
    const periods = [...new Set(lines.map((l) => l.period))];
    showMenu(e.clientX, e.clientY, [
      ...periods.map((n): [string, () => void] => [`🔔 RCI${n} が ${rciLevel(v)} に来たら`, () => add(n, false)]),
      ...periods.map((n): [string, () => void] => [`🔔 RCI${n} が ±${rciLevel(v, true)} の内側に入ったら`, () => add(n, true)]),
    ]);
  };
  p.onRciMove = (id, v, done) => setRciAlerts(rciAlertsOf(md.symbol).map((a) => (a.id === id ? { ...a, p: rciLevel(v, a.rci!.inside) } : a)), done);
  p.onRciDelete = (id) => setRciAlerts(rciAlertsOf(md.symbol).filter((a) => a.id !== id));
}

/** 前はプロジェクトの図形に持っていたアラートの線を、共通のアラートへ移す（1 回だけ） */
function moveProjectAlerts() {
  let moved = 0;
  for (const [sym, list] of Object.entries(state.drawings)) {
    const lines = (list ?? []).filter(isAlertLine);
    if (!lines.length) continue;
    const have = priceAlerts.filter((a) => a.sym === sym && !a.rci);
    const add = lines.filter((d) => !have.some((a) => a.id === d.id)).map((d) => ({ id: d.id, sym, p: d.points[0].p, t: d.points[0].t, tf: d.tf, created: d.created }));
    const merged = [...have, ...add];
    priceAlerts = [...priceAlerts.filter((a) => a.sym !== sym || a.rci), ...merged];
    putAlerts(sym, merged);
    state.drawings[sym] = list.filter((d) => !isAlertLine(d));
    moved += lines.length;
  }
  if (moved) save();
}

function watchPriceAlerts() {
  const es = new EventSource('/api/alerts/stream');
  // 保存先を読めないとサーバーは断る（503）。そのときつなぎ直さないので、少し待ってからつなぎ直す
  es.onerror = () => {
    if (es.readyState !== EventSource.CLOSED) return;
    setTimeout(watchPriceAlerts, 15_000);
  };
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data) as { type: 'list'; alerts: PriceAlert[] } | { type: 'fired'; alert: PriceAlert; title: string; body: string };
    if (e.type === 'list') {
      priceAlerts = e.alerts;
      if (!alertsLoaded) {
        alertsLoaded = true;
        moveProjectAlerts();
      }
      showAlertsOnCharts();
      showRciAlerts();
    } else if (e.type === 'fired') {
      // Mac の通知は開発サーバーがもう出している。ここは音と画面の知らせだけ
      fireAlert(e.title, e.body, `line:${e.alert.id}`, toast, false);
    }
  };
}

function checkAlerts(price: number) {
  if (!live || peek || !Number.isFinite(price)) return;
  if (alertState?.sym !== md.symbol) alertState = { sym: md.symbol, rciIn: null, rciBar: NaN };
  const st = alertState;
  const sym = md.symbol.toUpperCase();
  // 価格のアラート（線）は開発サーバーが全部の銘柄で見張る（watchPriceAlerts。2026-11-27）。ここは RCI だけ
  // RCI の 0 付近
  const z = rciZoneCfg;
  if (!z.alert || !(z.tf in TIMEFRAMES) || !md.bid.length) return;
  const tf = z.tf as Timeframe;
  const { agg, times, closes } = getAgg(tf);
  const k = lastLE(agg.starts, cursor);
  if (k < z.period - 1) return;
  // 今の価格が、まだ取り込んでいない次の足のものなら、今の足の終値を使う（足の変わり目の 1 分だけ）
  const size = TIMEFRAMES[tf] * 60_000;
  const close = liveBar && liveBar.t >= times[k] + size ? md.bid[cursor].c : price;
  const v = rciAt(closes, k, z.period, close);
  const inside = Math.abs(v) <= z.level;
  const was = st.rciIn;
  st.rciIn = inside;
  if (was === false && inside && st.rciBar !== times[k]) {
    st.rciBar = times[k];
    fireAlert(`${sym} ${tf} の RCI${z.period}`, `±${z.level} の内側に入りました（今 ${v.toFixed(1)}）`, `rci:${md.symbol}:${times[k]}`, toast);
  }
}

// ---------------- ライブ ----------------
// 最新の足まで進み、MT4 から新しい 1 分足が届くたびに自動で進む。本物のチャートを見ているように使う。
// T580 の EA が 1 秒ごとに直接送る価格（/api/mt4/tick）で、できかけの足も毎秒動かす（見せるだけで、約定は終わった足で決める）。
// 直接届かないときは、開発サーバーが共有フォルダから取り込む足（15 秒ごとに見る）で進む。
// 約定・決済は知らせるが止まらない。再生・戻る・移動でやめる

function setLive(on: boolean) {
  if (live === on) return;
  if (on) exitPeek();
  live = on;
  alertState = null;
  const b = $('#live');
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('live-on', on);
  if (on) void followLatest(true);
  else if (liveBar) {
    liveBar = null;
    renderChart(false, true);
    renderQuotes();
  }
  if (!on) {
    for (const p of panes) p.setCountdown(null);
    closeLiveStream();
  } else openLiveStream();
  syncAlwaysLive();
}

// ---- いつもライブ（プロジェクトごと。2026-11-30）----
// ライブはプロジェクトに保存しないので、開き直し・切り替え・自動の読み直しで黙って外れ、Space や ← の押し間違いでも外れていた

/** ● ライブの横のスイッチと「ライブ停止中」の帯 */
function syncAlwaysLive() {
  $('#live').classList.toggle('always', !!state.alwaysLive);
  $('#live-banner').hidden = !state.alwaysLive || live;
}

/** いつもライブの間は、再生・1 本進む/戻るを受け付けない（受け付けなかったら true） */
function keptLive(): boolean {
  if (!state.alwaysLive || !live) return false;
  toast('いつもライブ中です（止めるときは「● ライブ」をクリック）');
  return true;
}

function toggleAlwaysLive() {
  if (!state.alwaysLive) {
    // 最新まで進むので、過去の検証で間違って入れないように確かめる
    if (!live && !mt4Mode() && test().actions.length > 0 && !confirm('このプロジェクトには仮想の取引があります。「いつもライブ」にすると、最新の足まで進みます（開くたびに）。\n\n入れますか？')) return;
    state.alwaysLive = true;
    setLive(true);
    void pollBars();
    toast('このプロジェクトは「いつもライブ」にしました（もう一度スイッチを押すと解除）');
  } else {
    state.alwaysLive = undefined;
    toast('「いつもライブ」を解除しました');
  }
  syncAlwaysLive();
  save(true);
}

/** ライブ: 直接届いた今の価格を見る（1 秒ごと） */
type LiveMsg = { tick: { bid: number; bar: Bar | null } | null; latest: number | null };

/** ライブ: 開発サーバーから価格を流してもらう接続（ライブの間だけ。価格が届いた瞬間に来る） */
let liveStream: EventSource | null = null;
let liveStreamSym = '';
/** 最後に流れてきた時刻（途切れていれば 1 秒ごとに見に行く形に戻す） */
let liveStreamAt = 0;

function openLiveStream() {
  if (liveStream && liveStreamSym === md.symbol) return;
  closeLiveStream();
  liveStreamSym = md.symbol;
  const es = new EventSource(`/api/mt4/stream?sym=${md.symbol}`);
  const sym = md.symbol;
  es.onmessage = (e) => {
    // 銘柄を切り替えた後に届いた前の銘柄の分は使わない
    if (sym !== md.symbol) return;
    liveStreamAt = Date.now();
    void applyLive(JSON.parse(e.data) as LiveMsg);
  };
  // 切れたらブラウザが自分でつなぎ直す（サーバーを起動し直したときなど）
  liveStream = es;
}

function closeLiveStream() {
  liveStream?.close();
  liveStream = null;
  liveStreamAt = 0;
}

/** 1 秒ごと: 残り時間を進め、流してもらう接続を保つ。途切れていれば見に行く */
let tickBusy = false;
async function pollTick() {
  // 今の足の残り時間は、価格が届かない秒も進める
  for (const p of visiblePanes()) p.setCountdown(live ? Date.now() : null);
  if (!live) return closeLiveStream();
  openLiveStream();
  // 移っている最中などで置いていかれていたら、追いつく
  if (!traveling && runner && cursor < md.bid.length - 1) void followLatest();
  if (tickBusy || traveling || Date.now() - liveStreamAt < 3000) return;
  tickBusy = true;
  try {
    const sym = md.symbol;
    const res = await fetch(`/api/mt4/tick?sym=${sym}`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok || !res.headers.get('content-type')?.includes('json')) return;
    const r = (await res.json()) as LiveMsg;
    if (sym === md.symbol) await applyLive(r);
  } finally {
    tickBusy = false;
  }
}

/** 届いた今の価格をチャートに出す（描くのは 1 コマに 1 回まで） */
let liveFrame = 0;
let barsBusy = false;
async function applyLive(r: LiveMsg) {
  if (!live || traveling) return;
  const mdNow = md;
  // 新しく終わった足が取り込まれていれば、先に足して進む
  if (r.latest && r.latest > (manifest?.symbols[md.symbol]?.titan?.to ?? -Infinity) && !barsBusy) {
    barsBusy = true;
    await pollBars().finally(() => (barsBusy = false));
  }
  if (!live || md !== mdNow) return;
  const last = md.bid[md.bid.length - 1];
  const bar = r.tick?.bar && last && r.tick.bar.t > last.t ? r.tick.bar : null;
  if (r.tick && !bar && !liveBar) checkAlerts(r.tick.bid);
  if (!bar && !liveBar) return;
  liveBar = bar;
  liveBarSym = md.symbol;
  if (r.tick) checkAlerts(r.tick.bid);
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    if (!live) return;
    renderChart(false, true);
    updateRciMonitor();
    const b = liveBar;
    if (b && cursor === md.bid.length - 1) {
      const spread = md.ask[cursor].c - md.bid[cursor].c;
      $('#bid-big').textContent = formatPrice(b.c, md.digits);
      $('#ask-big').textContent = formatPrice(b.c + spread, md.digits);
    }
  });
}

/** 最新の足まで進む（first: ライブを始めたとき。遠い過去にいれば「移動」と同じく読みながら進む） */
async function followLatest(first = false) {
  if (!live || traveling || !runner) return;
  if (md.hasLater) {
    await travel(Date.now(), false, true);
    return;
  }
  const last = md.bid.length - 1;
  if (last > cursor) goTo(last, true, !first);
  if (first) scrollToNow();
}

function maybeLoadLater() {
  if (loadingLater || !md.hasLater || cursor < md.bid.length - 3 * DAY_BARS) return;
  loadingLater = true;
  const mdNow = md;
  md.loadLater(1)
    // 上限を超えたら、古い月を捨てる（長い検証でもメモリが増えないように）
    .then(() => {
      const [lo, hi] = md.windowRange;
      if (hi - lo + 1 > MAX_MONTHS) return md.setWindow(hi - MAX_MONTHS + 1, hi);
    })
    .then(syncUsd)
    .then(() => {
      if (md !== mdNow) return;
      dataChanged();
      renderChart(true, true);
    })
    .finally(() => (loadingLater = false));
}

let warnedWindow = false;
function loadEarlier(pane?: ChartPane) {
  if (loadingEarlier || !md.hasEarlier) return;
  // H1 以上のチャートは、1 時間足でさらに前を足す（1 分足の 30 か月の上限は関係ない）
  if (pane && TIMEFRAMES[pane.tf] >= 60) {
    loadingEarlier = true;
    const mdNow = md;
    const oldest = hourlyBefore()[0]?.t ?? md.bid[0].t;
    loadHourly(oldest - 365 * 86_400_000)
      .then((added) => {
        if (!added || md !== mdNow) return;
        dataChanged();
        renderChart(true, true);
      })
      .finally(() => (loadingEarlier = false));
    return;
  }
  const room = MAX_MONTHS - md.windowMonths;
  if (room <= 0) {
    if (!warnedWindow) toast(`H1 より短い時間足で読み込めるのは ${MAX_MONTHS} か月分までです。もっと前は H1 以上の時間足で見るか、「移動」で日時を選んでください`);
    warnedWindow = true;
    return;
  }
  loadingEarlier = true;
  const mdNow = md;
  md.loadEarlier(Math.min(3, room))
    .then(syncUsd)
    .then(() => {
      if (md !== mdNow) return;
      dataChanged();
      renderChart(true, true);
    })
    .finally(() => (loadingEarlier = false));
}

// ---------------- 表示 ----------------
function renderChart(reset = false, keepView = false) {
  for (const p of visiblePanes()) p.render(reset, keepView);
}

function scrollToNow() {
  for (const p of visiblePanes()) p.scrollToNow();
}

function renderQuotes() {
  const bid = md.bid[cursor].c;
  const ask = md.ask[cursor].c;
  const est = md.askEstimated[cursor] === 1;
  $('#bid-big').textContent = formatPrice(bid, md.digits);
  $('#ask-big').textContent = formatPrice(ask, md.digits);
  $('#spread').textContent = `${((ask - bid) / spec.pip).toFixed(1)} pips${md.spreadIsFixed ? '（固定）' : est ? '（推定）' : ''}`;
  $('#spread').title = md.spreadIsFixed
    ? 'この検証は固定スプレッドです（新しい検証を始めるときに決めます）'
    : est
      ? 'この時間の Ask はデータに無いため、直前のスプレッドで推定しています'
      : '';
  clockEl.textContent = formatTime(md.bid[cursor].t + 60_000, state.zone, rule);
  const view = {
    positions: account.positions,
    orders: account.orders,
    history: account.history,
    ask,
    askEstimated: est,
    digits: md.digits,
    preview: eoPreview(),
    imported: mt4View(),
  };
  for (const p of visiblePanes()) p.overlay.update(view);
  eoRender();
}

// ---------------- MT4 の取引を口座にする（「新しい検証」で選ぶ） ----------------
// 読み込んだ MT4 履歴の取引を、リプレイの時刻に合わせて口座に入れる。記録の時刻に建ち、記録の時刻・価格・損益で決済する
// （計算し直さない。R2）。保有中の含み損益だけはチャートの価格で計算する。

/** この検証の口座が MT4 の取引か（MT4 履歴はあとから読み込んでもよい。読み込むまでは入金だけの口座） */
function mt4Mode(): boolean {
  return state.test?.source === 'mt4';
}

/** 読み込んだ履歴の元（MT5 の口座のプロジェクトなら MT5） */
const mt4Name = () => (state.mt4?.account ? 'MT5' : 'MT4');

let mt4AccountCache: { key: string; account: Account } | null = null;

/** 今の時刻（cursor の足の終わり）までの MT4 の取引でできた口座 */
function mt4Account(): Account {
  const t = test();
  const now = md.bid[cursor].t + 60_000;
  const key = `${now}:${mt4Rev}:${state.mt4?.month}:${mt4Offset().hours}:${md.symbol}:${t.startTime}:${t.initialBalance}`;
  if (mt4AccountCache?.key === key) return mt4AccountCache.account;
  const a = buildMt4Account(spec, account.settings, mt4All(), {
    start: t.startTime,
    balance: t.initialBalance,
    now,
    symbol: md.symbol,
    toUtc: mt4ToUtc,
    pipOf,
    source: mt4Name(),
  });
  a.time = md.bid[cursor].t;
  mt4AccountCache = { key, account: a };
  return a;
}

/** ターミナル・成績に出す口座（MT4 の取引の検証なら、その口座） */
function shownAccount(): Account {
  return mt4Mode() ? mt4Account() : account;
}

/** ターミナルをたたんでいるか（この機器の localStorage に覚える） */
let termCollapsed = false;
const TERM_COLLAPSED_KEY = 'fxp.terminalCollapsed';
function setTermCollapsed(on: boolean, render = true) {
  termCollapsed = on;
  $('#terminal').classList.toggle('collapsed', on);
  const b = $('#term-toggle');
  b.textContent = on ? '▴' : '▾';
  b.title = on ? 'ターミナルを開く（Ctrl+T）' : 'ターミナルをたたむ（Ctrl+T。チャートを大きく見るため）';
  try {
    localStorage.setItem(TERM_COLLAPSED_KEY, on ? '1' : '0');
  } catch {
    /* 覚えられなくても、今の画面では効いている */
  }
  // 開いたときは中身を出し直す（たたんでいる間は描かなくてよいように）
  if (!on && render) renderTerminal(true);
}

function renderTerminal(force = false) {
  const now = performance.now();
  if (!force && playing && now - lastTerminalRender < 200) return;
  lastTerminalRender = now;
  const scroll = termBody.scrollTop;
  const ctx = { account: shownAccount(), readOnly: mt4Mode(), historySort: state.historySort, feed, index: cursor, digits: md.digits, time: (t: number) => formatTime(t, state.zone, rule) };
  const tab = state.terminalTab as TerminalTab;
  document.querySelectorAll<HTMLButtonElement>('#terminal-tabs button[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  if (tab === 'memo') {
    // 書いている途中で作り直すと入力が消えるので、一度だけ作る
    if (!termBody.querySelector('#memo')) {
      termBody.innerHTML = `<textarea id="memo" spellcheck="false" placeholder="このプロジェクトのメモ。何を検証しているか（手法・ルール・期間）、気づいたこと、次にやることなど。プロジェクトと一緒に保存されます"></textarea>`;
      const area = termBody.querySelector<HTMLTextAreaElement>('#memo')!;
      area.value = state.note ?? '';
      area.addEventListener('input', () => {
        state.note = area.value;
        renderProjectButton();
        save();
      });
    }
    return;
  }
  const html =
    tab === 'history'
      ? renderHistory(ctx)
      : tab === 'stats'
        ? renderStatsTab()
        : tab === 'mt4'
          ? renderMt4(mt4Rows(), mt4Info(), md.digits, ctx.time, !!state.mt4OldestFirst)
          : renderTrade(ctx);
  // 中身が変わっていなければ作り直さない（再生中は 0.2 秒ごとに来るので、MT4 履歴の数百行を毎回作り直して重かった。2026-12-04）
  // 札の印（markTagBadges）は作り直した中身に付ける（作り直さないときに付けると、印が積み重なる）
  if (force || html !== lastTerminalHtml || !termBody.firstElementChild || termBody.querySelector('#memo')) {
    termBody.innerHTML = html;
    lastTerminalHtml = html;
    markTagBadges();
  }
  termBody.scrollTop = scroll;
  markPickedRow();
  document.querySelectorAll<HTMLButtonElement>('#terminal-tabs button[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
}

// ---------------- 成績 ----------------

/** 保有中に一番不利・有利だった値幅（pips）。今の銘柄で、その期間の価格データがあるときだけ */
function excursion(symbol: string, side: 'buy' | 'sell', openTime: number, closeTime: number, openPrice: number, closePrice: number) {
  if (symbol.toLowerCase() !== md.symbol) return { mae: null, mfe: null };
  const i0 = md.indexAtOrBefore(openTime);
  const i1 = md.indexAtOrBefore(closeTime);
  if (i0 < 0 || i1 < i0 || openTime - md.bid[i0].t > 60_000) return { mae: null, mfe: null };
  return excursionOf(md.bid, md.ask, i0, i1, side, openPrice, closePrice, spec.pip);
}

/** 銘柄ごとの 1 pip（口座履歴にほかの銘柄が混ざっていても pips を正しく出すため） */
function pipOf(symbol: string): number {
  const s = symbol.toLowerCase();
  // ほかの株価指数・暗号資産（MT4 の履歴に混ざることがある）は 1 ポイントを 1 pip とする（BTCUSD・JP225 は symbolSpec のとおり）
  if (/eth|us30|nas|spx|ger|dax/.test(s)) return 1;
  const digits = manifest?.symbols[s]?.digits ?? (/jpy/i.test(s) || /xau/i.test(s) ? 3 : /btc/i.test(s) ? 2 : /225/.test(s) ? 1 : 5);
  return symbolSpec(s, digits).pip;
}

function statsRecords(source: 'virtual' | 'mt4'): TradeRecord[] {
  if (source === 'mt4') {
    return mt4All()
      .filter((t) => t.closeServer !== null && t.closePrice !== null)
      .map((t) => {
        const openTime = mt4ToUtc(t.openServer);
        const closeTime = mt4ToUtc(t.closeServer!);
        const dir = t.side === 'buy' ? 1 : -1;
        return {
          ticket: t.ticket,
          symbol: t.symbol,
          side: t.side,
          lots: t.lots,
          openTime,
          closeTime,
          openPrice: t.openPrice,
          closePrice: t.closePrice!,
          sl: t.sl,
          tp: t.tp,
          profit: t.profit + t.swap + t.commission,
          pips: ((t.closePrice! - t.openPrice) * dir) / pipOf(t.symbol),
          // MT4 の履歴には決済の理由が無いので、記録の価格が S/L・T/P と同じかで見分ける
          reason: t.sl !== null && Math.abs(t.closePrice! - t.sl) < pipOf(t.symbol) * 0.5 ? 'sl' : t.tp !== null && Math.abs(t.closePrice! - t.tp) < pipOf(t.symbol) * 0.5 ? 'tp' : 'manual',
          ...excursion(t.symbol, t.side, openTime, closeTime, t.openPrice, t.closePrice!),
        } satisfies TradeRecord;
      });
  }
  return shownAccount().history.flatMap((h) => {
    if (h.kind !== 'trade') return [];
    const dir = h.side === 'buy' ? 1 : -1;
    return [
      {
        ticket: h.ticket,
        symbol: h.symbol.toUpperCase(),
        side: h.side,
        lots: h.lots,
        openTime: h.openTime,
        closeTime: h.closeTime,
        openPrice: h.openPrice,
        closePrice: h.closePrice,
        sl: h.sl,
        tp: h.tp,
        profit: h.profit,
        pips: ((h.closePrice - h.openPrice) * dir) / pipOf(h.symbol),
        reason: h.reason,
        // 口座が保有中に記録した値（価格データを読み込んでいない昔の取引でも分かる）。以前の記録には無いので、そのときは価格データから求める
        ...(h.mae !== undefined && h.mfe !== undefined
          ? { mae: h.mae / pipOf(h.symbol), mfe: h.mfe / pipOf(h.symbol) }
          : excursion(h.symbol, h.side, h.openTime, h.closeTime, h.openPrice, h.closePrice)),
      } satisfies TradeRecord,
    ];
  });
}

let statsCache: { key: string; a: Analysis; total: number } | null = null;
/** 成績に数えるエントリー時刻（表示の時刻帯。共通の設定の statsHours。初めは全部） */
let statsHours: HourRange = ALL_HOURS;

function currentAnalysis(): { a: Analysis; source: 'virtual' | 'mt4'; initial: number; total: number } {
  const source = state.statsSource === 'mt4' && state.mt4 ? 'mt4' : 'virtual';
  const initial = source === 'virtual' ? test().initialBalance : 0;
  const key = `${source}:${mt4Mode()}:${shownAccount().history.length}:${mt4Rev}:${state.mt4?.month}:${mt4Offset().hours}:${state.zone}:${dataVersion}:${md.symbol}:${statsHours.from}-${statsHours.to}`;
  if (statsCache?.key !== key) {
    const toWall = (t: number) => toDisplay(t, state.zone, rule);
    const all = statsRecords(source);
    // エントリーした時刻（表示の時刻帯）で絞る
    const records = all.filter((r) => inHours(new Date(toWall(r.openTime)).getUTCHours(), statsHours));
    statsCache = { key, a: analyze(records, initial, spec.pip, toWall), total: all.length };
  }
  return { a: statsCache.a, source, initial, total: statsCache.total };
}

function statsInfo(source: 'virtual' | 'mt4') {
  return {
    sourceLabel:
      (source === 'mt4' ? `${mt4Name()} の履歴（${state.mt4?.fileName ?? ''}）` : mt4Mode() ? `${mt4Name()} の取引（この検証の口座。${state.mt4?.fileName ?? ''}）` : '仮想の取引') +
      (source === 'mt4' || mt4Mode() ? monthLabel() : '') +
      (isAllHours(statsHours) ? '' : `・エントリー ${statsHours.from}〜${statsHours.to} 時`),
    symbolLabel: md.symbol.toUpperCase(),
    hasBalance: source === 'virtual',
  };
}

function renderStatsTab(): string {
  const { a, source, initial, total } = currentAnalysis();
  const btn = (src: string, label: string, disabled = false) =>
    `<button type="button" data-action="stats-src" data-src="${src}" aria-pressed="${source === src}" ${disabled ? 'disabled title="MT4 履歴タブで読み込むと選べます"' : ''}>${label}</button>`;
  const months = mt4Months();
  const month =
    state.mt4 && (source === 'mt4' || mt4Mode())
      ? `<select data-action="mt4-month" title="この月（サーバー時刻）に決済した MT4 の取引だけを使います（MT4 履歴タブと共通）">
          <option value="">すべての月</option>${months.map((m) => `<option value="${m}" ${m === state.mt4?.month ? 'selected' : ''}>${m.replace('-', ' 年 ')} 月</option>`).join('')}
        </select>`
      : '';
  const bar = `<div class="mt4-bar">${btn('virtual', mt4Mode() ? `この検証の口座（${mt4Name()}）` : '仮想の取引')}${btn('mt4', state.mt4?.account ? 'MT5 の履歴' : 'MT4 の履歴', !state.mt4)}${month}
    <span class="sep"></span>
    ${hoursPicker(a.summary.trades, total)}
    <span class="sep"></span>
    <button type="button" data-action="export-csv" title="取引の一覧を CSV で保存（Excel で開ける）">CSV で書き出す</button>
    <button type="button" data-action="export-html" title="グラフ付きのレポートを 1 つの HTML ファイルで保存">レポートを書き出す</button>
    <span class="hint">MAE・MFE（含み損益の最大）は、今の銘柄で価格データがある取引だけ計算します</span></div>`;
  // 一番上は簡単な一覧。詳しい分析はその下（書き出したレポートと同じ内容）
  const detail = a.summary.trades ? `<h3 class="detail-head">詳しい分析</h3>${reportBody(a, statsInfo(source), initial)}` : reportBody(a, statsInfo(source), initial);
  return bar + (a.summary.trades ? quickSummary(a.summary, statsInfo(source)) + reasonCard(a.trades, source, true) + `<div class="report">${tpSimCard()}</div>` : '') + detail;
}

// ---------------- T/P を変えたら（試算） ----------------
// 今の銘柄の取引を、建値・S/L はそのまま T/P だけ S/L の幅 × 1〜3 に置き直して、1 分足でどちらに先に届くかを数える（src/trade/tpSim.ts）。
// 昔の月も読むので、ボタンを押したときだけ計算する。リプレイの時刻より先の足は使わない

let tpSim: { key: string; running: boolean; done: number; total: number; rows: TpSimRow[]; actual: TpSimRow | null; skipped: number; error?: string } | null = null;

async function runTpSim() {
  const { a } = currentAnalysis();
  const key = statsCache!.key;
  const list = a.trades.filter((t) => (t.symbol ?? md.symbol).toLowerCase() === md.symbol).sort((x, y) => x.openTime - y.openTime);
  const spread = (state.test?.spreadPips?.[md.symbol] ?? DEFAULT_SPREAD_PIPS[md.symbol] ?? 0) * spec.pip;
  const now = md.bid[cursor].t;
  tpSim = { key, running: true, done: 0, total: list.length, rows: [], actual: null, skipped: 0 };
  const results = TP_MULTIPLES.map(() => [] as (number | 'open' | null)[]);
  // 建てた月から 3 か月分の足（同じ月に建てた取引は使い回す）
  let win = { mi: -1, bars: [] as Bar[] };
  try {
    for (const t of list) {
      const mi = md.monthIndexOf(t.openTime);
      if (mi < 0) {
        results.forEach((r) => r.push('open'));
        continue;
      }
      if (win.mi !== mi) {
        const parts: Bar[][] = await Promise.all(md.months.slice(mi, mi + 3).map(peekMonth));
        win = { mi, bars: parts.flat().filter((b) => b.t <= now) };
      }
      TP_MULTIPLES.forEach((k, i) => results[i].push(simulateTp(t, win.bars, spread, k)));
      tpSim.done++;
      if (tpSim.done % 20 === 0 && state.terminalTab === 'stats') renderTerminal(true);
    }
    tpSim.rows = TP_MULTIPLES.map((k, i) => summarizeTp(k, results[i]));
    tpSim.actual = summarizeTp(0, list.map(rMultiple));
    tpSim.skipped = results[0].filter((x) => x === null).length;
  } catch (e) {
    tpSim.error = e instanceof Error ? e.message : String(e);
  }
  tpSim.running = false;
  if (state.terminalTab === 'stats') renderTerminal(true);
}

function tpSimCard(): string {
  const head = '<h3>T/P を変えたら（試算。建値・S/L はそのまま、T/P だけを S/L の幅 × 倍率に置き直す）</h3>';
  const sim = tpSim && tpSim.key === statsCache?.key ? tpSim : null;
  const hint =
    '<p class="hint">今の銘柄の取引を 1 分足でたどり、S/L と新しい T/P のどちらに先に届くかを数えます。手で早く決済した取引も、どちらかに届くまで持っていたとみなします。約定の決まりは口座と同じ（売りは Ask・同じ足で両方なら陽線は安値が先）。S/L を建値や利益側に動かした取引は数えません。建てた月から 3 か月のうちに届かなかったものは「決まらず」。</p>';
  if (!sim || (!sim.running && !sim.rows.length && !sim.error))
    return `<section class="card wide">${head}<button type="button" data-action="tp-sim">試算する</button>${hint}</section>`;
  if (sim.running) return `<section class="card wide">${head}<p>計算中… ${sim.done} / ${sim.total} 回</p></section>`;
  if (sim.error) return `<section class="card wide">${head}<p class="neg">計算できませんでした: ${sim.error}</p><button type="button" data-action="tp-sim">もう一度</button></section>`;
  const tone = (v: number) => (v < 0 ? 'neg' : v > 0 ? 'pos' : '');
  const best = Math.max(...sim.rows.map((r) => r.totalR));
  const row = (label: string, r: TpSimRow, strong = false) =>
    `<tr${strong ? ' class="tp-best"' : ''}><td>${label}</td><td class="num">${r.trades}</td><td class="num">${r.wins}</td><td class="num">${r.losses}</td><td class="num">${r.winRate.toFixed(0)}%</td><td class="num ${tone(r.totalR)}">${r.totalR.toFixed(1)}</td><td class="num ${tone(r.avgR)}">${r.avgR.toFixed(2)}</td><td class="num neg">${r.maxDrawdownR.toFixed(1)}</td><td class="num">${r.open || ''}</td></tr>`;
  const rows = [sim.actual ? row('実際（記録どおり）', sim.actual) : '', ...sim.rows.map((r) => row(`${r.k} 倍${r.k === 1 ? '（1:1）' : ''}`, r, r.totalR === best))].join('');
  return `<section class="card wide">${head}<table class="report-table"><thead><tr><th>T/P</th><th>回数</th><th>勝ち</th><th>負け</th><th>勝率</th><th>合計 R</th><th>1 回あたり R</th><th>最大ドローダウン（R）</th><th>決まらず</th></tr></thead><tbody>${rows}</tbody></table>
    <button type="button" data-action="tp-sim">計算し直す</button>${sim.skipped ? `<span class="hint">（S/L を動かした ${sim.skipped} 回は数えていません）</span>` : ''}${hint}</section>`;
}

/** 成績に数えるエントリー時刻を選ぶ欄（〜時から〜時まで。全部なら「0 時〜24 時」） */
function hoursPicker(shown: number, total: number): string {
  const zone = state.zone === 'jst' ? '日本時間' : 'サーバー時間';
  const opt = (h: number, sel: number) => `<option value="${h}" ${h === sel ? 'selected' : ''}>${h} 時</option>`;
  const from = Array.from({ length: 24 }, (_, h) => opt(h, statsHours.from)).join('');
  const to = Array.from({ length: 24 }, (_, h) => opt(h + 1, statsHours.to)).join('');
  const note = isAllHours(statsHours) ? '全部' : `${total} 回中 ${shown} 回`;
  return `<span class="stats-hours" title="この時間にエントリーした取引だけで成績を出します（${zone}。始まりの方が遅ければ日をまたぐ。0 時〜24 時で全部）。本番でエントリーできる時間の成績を見るため">エントリー
    <select data-action="stats-hours" data-end="from">${from}</select>〜<select data-action="stats-hours" data-end="to">${to}</select>
    <span class="hint">${note}</span>${isAllHours(statsHours) ? '' : ' <button type="button" data-action="stats-hours-all" title="全部の時間に戻す">全部</button>'}</span>`;
}

function setStatsHours(r: HourRange) {
  statsHours = isAllHours(r) ? ALL_HOURS : r;
  void saveAppSettings({ statsHours });
  renderTerminal(true);
}

// ---------------- 敗因・勝因の札 ----------------
// 決済した取引に札を付け（履歴の行・チャートの矢印の右クリック）、成績タブで札ごとに数える。
// 負けた取引には敗因、勝った取引には勝因の一覧を出す。一覧と札は全部のプロジェクトで共通の設定（MT4 の取引は月ごとのプロジェクトをまたぐため）。

/** 敗因・勝因の一覧（共通の設定の lossReasons・winReasons。無ければ初期の一覧） */
let lossReasons: LossReason[] = DEFAULT_LOSS_REASONS;
let winReasons: LossReason[] = DEFAULT_WIN_REASONS;
/** 取引ごとの札（キーは tagKeyOf） */
let tradeTags: Record<string, string[]> = {};

/** 勝ち・負けで使う一覧と、その呼び名 */
const reasonKind = (win: boolean) => (win ? { list: winReasons, label: '勝因', prefix: 'w' } : { list: lossReasons, label: '敗因', prefix: 'r' });

function setReasons(win: boolean, list: LossReason[]) {
  if (win) winReasons = list;
  else lossReasons = list;
}

/**
 * 札のキー。MT4 の取引は注文番号だけで決まる（どのプロジェクトから付けても同じ取引）。
 * 仮想の取引は検証をやり直すと番号が重なるので、プロジェクトと建てた時刻も入れる
 */
function tagKeyOf(mt4: boolean, ticket: number, openTime: number): string {
  // MT5 の口座（Funded7 など）の注文番号は MT4 と重なることがあるので、口座番号を付けて分ける
  if (state.mt4?.account && (mt4 || mt4Mode())) return `f:${state.mt4.account}:${ticket}`;
  return mt4 || mt4Mode() ? `m:${ticket}` : `v:${currentMeta().id}:${ticket}:${openTime}`;
}

const tagsOf = (key: string) => tradeTags[key] ?? [];

function saveTags() {
  void saveAppSettings({ tradeTags, lossReasons, winReasons });
}

/** 取引の札を付け外しする欄を開く（kind は履歴の行の種類。history なら close で取引を特定する）。勝ちなら勝因、負けなら敗因 */
function openTagPickerFor(kind: 'history' | 'mt4', ticket: number, close: number | undefined, x: number, y: number) {
  let openTime = 0;
  let profit: number;
  if (kind === 'history') {
    const h = shownAccount().history.find((r) => r.kind === 'trade' && r.ticket === ticket && r.closeTime === close);
    if (!h || h.kind !== 'trade') return;
    openTime = h.openTime;
    profit = h.profit;
  } else {
    const t = mt4Trades().find((x) => x.ticket === ticket);
    if (!t || t.closeServer === null) return;
    profit = t.profit + t.swap + t.commission;
  }
  const win = isWin(profit);
  const { label, prefix } = reasonKind(win);
  const list = () => reasonKind(win).list;
  const otherList = () => reasonKind(!win).list;
  const key = tagKeyOf(kind === 'mt4', ticket, openTime);
  const changed = () => {
    saveTags();
    renderTerminal(true);
  };
  openTagPicker(x, y, {
    title: `#${ticket} の${label}（${formatMoney(profit)} 円）`,
    label,
    reasons: list,
    selected: () => new Set(tagsOf(key)),
    onToggle: (id, on) => {
      const next = new Set(tagsOf(key));
      if (on) next.add(id);
      else next.delete(id);
      if (next.size) tradeTags[key] = [...next];
      else delete tradeTags[key];
      changed();
    },
    onAdd: (name) => {
      const found = list().find((r) => r.name === name);
      if (found) return found.id;
      const id = newReasonId(list(), prefix);
      setReasons(win, [...list(), { id, name }]);
      changed();
      return id;
    },
    onRename: (id, name) => {
      setReasons(win, list().map((r) => (r.id === id ? { ...r, name } : r)));
      changed();
    },
    size: tagPickerSize,
    onResize: (size) => {
      tagPickerSize = size;
      void saveAppSettings({ tagPickerSize: size });
    },
    copyLabel: reasonKind(!win).label,
    copyable: () => missingReasons(list(), otherList()),
    onCopy: (names) => {
      let next = list();
      for (const name of names) next = [...next, { id: newReasonId(next, prefix), name }];
      setReasons(win, next);
      changed();
    },
    onReorder: (ids) => {
      const byId = new Map(list().map((r) => [r.id, r]));
      setReasons(win, ids.map((id) => byId.get(id)!).filter(Boolean));
      changed();
    },
    onDelete: (id) => {
      setReasons(win, list().filter((r) => r.id !== id));
      for (const k of Object.keys(tradeTags)) {
        tradeTags[k] = tradeTags[k].filter((x) => x !== id);
        if (!tradeTags[k].length) delete tradeTags[k];
      }
      changed();
    },
  });
}

/** 履歴の行に、付けた札の数の印を出す（マウスを乗せると名前） */
function markTagBadges() {
  const tab = state.terminalTab;
  if (tab !== 'history' && tab !== 'mt4') return;
  const names = new Map([...lossReasons, ...winReasons].map((r) => [r.id, r.name]));
  const opens = new Map<string, number>();
  if (tab === 'history') for (const h of shownAccount().history) if (h.kind === 'trade') opens.set(`${h.ticket}:${h.closeTime}`, h.openTime);
  termBody.querySelectorAll<HTMLTableRowElement>(`tr[data-kind="${tab}"]`).forEach((row) => {
    const ticket = Number(row.dataset.ticket);
    const key = tab === 'mt4' ? tagKeyOf(true, ticket, 0) : tagKeyOf(false, ticket, opens.get(`${ticket}:${row.dataset.close}`) ?? 0);
    const tags = tagsOf(key).filter((id) => names.has(id));
    if (!tags.length) return;
    const badge = document.createElement('span');
    badge.className = 'tag-badge';
    badge.textContent = `🏷${tags.length}`;
    badge.title = tags.map((id) => names.get(id)).join('\n');
    row.cells[0]?.append(badge);
  });
}

/** 成績タブ（と書き出すレポート）の「敗因別」「勝因別」。links なら注文番号を押すとその取引へ飛ぶ */
function reasonCard(records: TradeRecord[], source: 'virtual' | 'mt4', links: boolean): string {
  const mt4 = source === 'mt4';
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const money = (v: number) => `<td class="num ${v < 0 ? 'neg' : v > 0 ? 'pos' : ''}">${formatMoney(v)}</td>`;
  const rCell = (list: TradeRecord[]) => {
    const rs = list.map(rMultiple).filter((r): r is number => r !== null);
    const sum = rs.reduce((a, b) => a + b, 0);
    return rs.length ? `<td class="num ${sum < 0 ? 'neg' : sum > 0 ? 'pos' : ''}">${sum.toFixed(1)}</td>` : '<td class="num">—</td>';
  };
  const section = (win: boolean) => {
    const { list, label } = reasonKind(win);
    const t = tallyReasons(records, list, (r) => tagsOf(tagKeyOf(mt4, r.ticket, r.openTime)), win);
    const ref = (r: TradeRecord, action: string) =>
      links ? `<a data-action="${action}" data-kind="${mt4 ? 'mt4' : 'history'}" data-ticket="${r.ticket}" data-close="${r.closeTime}" title="${action === 'reason-tag' ? `クリックでこの取引を表示して、${label}を付ける` : 'クリックでこの取引を表示'}">#${r.ticket}</a>` : `#${r.ticket}`;
    const rows = t.rows
      .map((x) => `<tr${links ? ` class="reason-row" draggable="true" data-reason="${x.reason.id}" data-win="${win ? 1 : 0}" title="ドラッグで並びを変える"` : ''}><td>${esc(x.reason.name)}</td><td class="num">${x.count}</td>${rCell(x.trades)}${money(x.profit)}<td class="num">${x.pips.toFixed(1)}</td>${money(x.profit / x.count)}<td class="tickets">${x.trades.map((r) => ref(r, 'reason-trade')).join(' ')}</td></tr>`)
      .join('');
    const untagged = t.untagged.length ? `<p class="hint">${label}の無い${win ? '勝ち' : '負け'} ${t.untagged.length} 件: ${t.untagged.map((r) => ref(r, 'reason-tag')).join(' ')}</p>` : '';
    const body = t.rows.length
      ? `<table class="report-table reason-table"><thead><tr><th>${label}</th><th>回数</th><th>R</th><th>損益</th><th>pips</th><th>1 回あたり</th><th>取引</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<p class="hint">まだ${label}を付けた取引がありません</p>`;
    return `<section class="card wide reason-card"><h3>${label}別</h3>${body}${untagged}</section>`;
  };
  // 勝因・敗因を同じ名前でまとめた勝ち負け（その条件が付いた取引は何勝何敗・何 R か。札の答え合わせに使う）
  const ref2 = (r: TradeRecord) =>
    links ? `<a data-action="reason-trade" data-kind="${mt4 ? 'mt4' : 'history'}" data-ticket="${r.ticket}" data-close="${r.closeTime}" title="クリックでこの取引を表示">#${r.ticket}</a>` : `#${r.ticket}`;
  const byName = tallyByName(records, lossReasons, winReasons, (r) => tagsOf(tagKeyOf(mt4, r.ticket, r.openTime)), rMultiple);
  const nameRows = byName
    .map((x) => {
      const avgR = x.rTrades ? x.r / x.rTrades : NaN;
      const tone = (v: number) => (v < 0 ? 'neg' : v > 0 ? 'pos' : '');
      return `<tr><td>${esc(x.name)}</td><td class="num">${x.trades}</td><td class="num">${x.wins}</td><td class="num">${x.losses}</td><td class="num">${((x.wins / x.trades) * 100).toFixed(0)}%</td><td class="num ${tone(x.r)}">${x.rTrades ? x.r.toFixed(1) : '—'}</td><td class="num ${tone(avgR)}">${x.rTrades ? avgR.toFixed(2) : '—'}</td><td class="tickets">${x.tickets.map((r) => ref2(r)).join(' ')}</td></tr>`;
    })
    .join('');
  const nameCard = byName.length
    ? `<section class="card wide reason-card"><h3>札ごとの勝ち負け（勝因・敗因を同じ名前でまとめる・R で比べる）</h3><table class="report-table reason-table"><thead><tr><th>札</th><th>回数</th><th>勝ち</th><th>負け</th><th>勝率</th><th>R</th><th>1 回あたり R</th><th>取引</th></tr></thead><tbody>${nameRows}</tbody></table><p class="hint">同じ名前の勝因と敗因を 1 つにまとめて、その札が付いた取引の勝ち負けを数えます。1 回あたり R がプラスなら、その条件の取引は勝ち越しています（円は複利で後半ほど大きくなるので R で比べます）。回数が 30 回くらいになるまでは偶然でも大きく動きます</p></section>`
    : '';
  const how = links ? '<p class="hint reason-how">口座履歴・MT4 履歴の行か、チャートの矢印を右クリックすると札を付けられます（負けは敗因・勝ちは勝因。1〜9 のキーでも付け外し）。表の行をドラッグすると並びを変えられます</p>' : '';
  return `<div class="report">${nameCard}${section(false)}${section(true)}</div>${how}`;
}

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportStats(kind: 'csv' | 'html') {
  const { a, source, initial } = currentAnalysis();
  const info = statsInfo(source);
  const date = new Date().toISOString().slice(0, 10);
  // 月を決めた MT4 の取引なら、毎月の振り返りのファイルと同じ名前（2026_10_stats）
  const monthly = state.mt4?.month && (source === 'mt4' || mt4Mode()) ? state.mt4.month.replace('-', '_') : '';
  const base = (monthly ? `${monthly}_stats` : `成績_${currentMeta().name}_${source === 'mt4' ? mt4Name() : '仮想'}_${date}`).replace(/[\\/:*?"<>|]/g, '_');
  const time = (t: number) => formatTime(t, state.zone, rule);
  if (kind === 'csv') {
    download(`${base}.csv`, tradesCsv(a.trades, time, md.digits, spec.pip, (t) => toDisplay(t, state.zone, rule)), 'text/csv');
  } else {
    const zone = state.zone === 'jst' ? '日本時間' : 'サーバー時間';
    const subtitle = `${currentMeta().name} ・ ${info.sourceLabel} ・ ${a.summary.trades} 回 ・ 時刻は${zone} ・ ${date} 作成`;
    const title = monthly ? `${monthly} 統計サマリー` : `成績レポート（${info.symbolLabel}）`;
    download(`${base}.html`, reportHtml(title, subtitle, reasonCard(a.trades, source, false) + reportBody(a, info, initial)), 'text/html');
  }
}

function mt4Info() {
  const m = state.mt4;
  if (!m) return null;
  const off = mt4Offset();
  return {
    fileName: m.fileName,
    offsetHours: off.hours,
    matched: off.matched,
    checked: off.checked,
    detected: off.detected,
    others: mt4All().length - mt4Trades().length,
    auto: !!m.auto,
    updated: m.auto ? historyMtime : 0,
    account: m.account ? `MT5 ${m.label ?? ''}（口座 ${m.account}）` : '',
    month: m.month ?? '',
    months: mt4Months(),
  };
}

function refresh() {
  renderChart();
  renderQuotes();
  renderTerminal();
  updateRciMonitor();
  save();
}

// ---------------- RCI の向きのモニター ----------------
let rciMonitorCfg: RciMonitorConfig = DEFAULT_RCI_MONITOR;
let updateRciMonitor: () => void = () => {};

/** M1〜D1 の RCI の向き（今の足は今の価格で計算。ライブでできかけの足があればその価格） */
const rciMonitorCache = new Map<string, RciCache>();
function rciDirections(period: number, margin: number): Record<string, RciDir> | null {
  if (peek || !md?.bid.length || !(cursor >= 0)) return null;
  const f = !peek && live && liveBar && liveBarSym === md.symbol && liveBar.t > (md.bid[md.bid.length - 1]?.t ?? Infinity) && cursor === md.bid.length - 1 ? liveBar : null;
  const price = f ? f.c : md.bid[cursor].c;
  const out: Record<string, RciDir> = {};
  for (const tf of MONITOR_TFS) {
    const { agg, times, closes } = getAgg(tf);
    const k = lastLE(agg.starts, cursor);
    // できかけの足が、まだ足の無い次の足のものか（M1 なら毎分、長い時間足は区切りをまたいだとき）
    const newBar = !!f && k >= 0 && f.t >= times[k] + TIMEFRAMES[tf] * 60_000 && (tf === 'M1' || isNewBar(tf, times[k], f.t));
    let cache = rciMonitorCache.get(tf);
    if (!cache) rciMonitorCache.set(tf, (cache = newRciCache()));
    out[tf] = rciDir(closes, k, period, price, newBar, margin, cache);
  }
  return out;
}

/** t が start で始まる足より後の足か（週末・休みで足の長さちょうどでないこともあるので、区切りで見る） */
function isNewBar(tf: Timeframe, start: number, t: number) {
  const k2 = aggregateWithIndex([{ t: start, o: 0, h: 0, l: 0, c: 0 }, { t, o: 0, h: 0, l: 0, c: 0 }] as Bar[], tf, rule).bars.length;
  return k2 > 1;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** 表示をクリックしたときにすること（無ければクリックできない） */
let toastAction: (() => void) | null = null;

/** 画面の下に短い知らせを出す。onClick を渡すと、クリックできる表示になる（少し長く出す） */
function toast(msg: string, onClick?: () => void) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  toastAction = onClick ?? null;
  el.classList.toggle('clickable', !!onClick);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show', 'clickable');
    toastAction = null;
  }, onClick ? 6000 : 3500);
}

function speedLabel(n: number) {
  return `${n} 本 / 秒`;
}

// ---------------- 注文の画面 ----------------
const num = (el: HTMLInputElement) => (el.value.trim() === '' ? null : Number(el.value));

function openOrderDialog(type: 'market' | PendingType = 'market', price?: number) {
  const dlg = $<HTMLDialogElement>('#order-dialog');
  $('#od-symbol').textContent = md.symbol.toUpperCase();
  $('#od-bid').textContent = formatPrice(md.bid[cursor].c, md.digits);
  $('#od-ask').textContent = formatPrice(md.ask[cursor].c, md.digits);
  $<HTMLSelectElement>('#od-type').value = type;
  $<HTMLInputElement>('#od-lots').value = String(state.lots);
  $<HTMLInputElement>('#od-price').value = price !== undefined ? formatPrice(price, md.digits) : formatPrice(md.bid[cursor].c, md.digits);
  $<HTMLInputElement>('#od-sl').value = '';
  $<HTMLInputElement>('#od-tp').value = '';
  $('#od-error').textContent = '';
  for (const id of ['#od-price', '#od-sl', '#od-tp']) $<HTMLInputElement>(id).step = String(10 ** -md.digits);
  syncOrderType();
  dlg.showModal();
}

function syncOrderType() {
  const market = $<HTMLSelectElement>('#od-type').value === 'market';
  $('#od-price-row').hidden = market;
  $('#od-market-buttons').hidden = !market;
  $('#od-place').hidden = market;
  $('#od-hint').textContent = `スプレッド ${((md.ask[cursor].c - md.bid[cursor].c) / spec.pip).toFixed(1)} pips。S/L・T/P は価格で入力します（空欄はなし）。`;
}

$('#od-type').addEventListener('change', syncOrderType);

function submitOrder(side: 'buy' | 'sell' | null) {
  const lots = Number($<HTMLInputElement>('#od-lots').value);
  const sl = num($<HTMLInputElement>('#od-sl'));
  const tp = num($<HTMLInputElement>('#od-tp'));
  const action: NewAction =
    side !== null
      ? { kind: 'market', side, lots, sl, tp }
      : { kind: 'pending', type: $<HTMLSelectElement>('#od-type').value as PendingType, price: Number($<HTMLInputElement>('#od-price').value), lots, sl, tp };
  const err = account.apply(feed, cursor, { ...action, t: md.bid[cursor].t } as Action);
  if (err) {
    $('#od-error').textContent = err;
    return;
  }
  record({ ...action, t: md.bid[cursor].t } as Action);
  state.lots = lots;
  lotsEl.value = String(lots);
  $<HTMLDialogElement>('#order-dialog').close();
  refresh();
}

$('#od-buy').addEventListener('click', () => submitOrder('buy'));
$('#od-sell').addEventListener('click', () => submitOrder('sell'));
$('#od-place').addEventListener('click', () => submitOrder(null));

let modifyTicket = 0;
function openModifyDialog(ticket: number) {
  const p = account.positions.find((x) => x.ticket === ticket);
  const o = account.orders.find((x) => x.ticket === ticket);
  if (!p && !o) return;
  modifyTicket = ticket;
  const f = (v: number | null) => (v === null ? '' : formatPrice(v, md.digits));
  $('#md-title').textContent = p ? `#${p.ticket} ${p.side} ${p.lots.toFixed(2)} ${p.symbol}` : `#${o!.ticket} ${o!.type} ${o!.lots.toFixed(2)} ${o!.symbol}`;
  $('#md-price-row').hidden = !o;
  $('#md-lots-row').hidden = !p;
  $('#md-close').hidden = !p;
  $('#md-delete').hidden = !o;
  $<HTMLInputElement>('#md-price').value = o ? f(o.price) : '';
  $<HTMLInputElement>('#md-sl').value = f((p ?? o)!.sl);
  $<HTMLInputElement>('#md-tp').value = f((p ?? o)!.tp);
  $<HTMLInputElement>('#md-lots').value = p ? p.lots.toFixed(2) : '';
  $('#md-error').textContent = '';
  for (const id of ['#md-price', '#md-sl', '#md-tp']) $<HTMLInputElement>(id).step = String(10 ** -md.digits);
  $<HTMLDialogElement>('#modify-dialog').showModal();
}

function modifyAction(kind: 'modify' | 'close' | 'cancel') {
  let a: NewAction;
  if (kind === 'modify') {
    const price = num($<HTMLInputElement>('#md-price'));
    a = { kind, ticket: modifyTicket, sl: num($<HTMLInputElement>('#md-sl')), tp: num($<HTMLInputElement>('#md-tp')), ...(price !== null ? { price } : {}) };
  } else if (kind === 'close') a = { kind, ticket: modifyTicket, lots: Number($<HTMLInputElement>('#md-lots').value) };
  else a = { kind, ticket: modifyTicket };
  const action = { ...a, t: md.bid[cursor].t } as Action;
  const err = account.apply(feed, cursor, action);
  if (err) {
    $('#md-error').textContent = err;
    return;
  }
  record(action);
  $<HTMLDialogElement>('#modify-dialog').close();
  refresh();
}

$('#md-apply').addEventListener('click', () => modifyAction('modify'));
$('#md-close').addEventListener('click', () => modifyAction('close'));
$('#md-delete').addEventListener('click', () => modifyAction('cancel'));

function onLineEdit(e: LineEdit) {
  const p = account.positions.find((x) => x.ticket === e.ticket);
  const o = account.orders.find((x) => x.ticket === e.ticket);
  const cur = p ?? o;
  if (!cur) return;
  if (e.field === 'price') act({ kind: 'modify', ticket: e.ticket, sl: cur.sl, tp: cur.tp, price: e.price });
  else act({ kind: 'modify', ticket: e.ticket, sl: e.field === 'sl' ? e.price : cur.sl, tp: e.field === 'tp' ? e.price : cur.tp });
  // 失敗したときも線を元の位置に戻す
  renderQuotes();
}

// ---------------- 新しい検証 ----------------
/** 新しい検証の画面に、選んだ銘柄のスプレッドを出す（今の検証の値、無ければ初期値） */
function fillSpreadInput() {
  const sym = $<HTMLSelectElement>('#nt-symbol').value || md.symbol;
  $('#nt-spread-symbol').textContent = sym.toUpperCase();
  $<HTMLInputElement>('#nt-spread').value = String(state.test?.spreadPips?.[sym] ?? DEFAULT_SPREAD_PIPS[sym] ?? 0.5);
}

/** 新しい検証の口座に出す MT5 の口座 */
let ntAccounts: Mt5Account[] = [];

function openNewTestDialog() {
  const sel = $<HTMLSelectElement>('#nt-symbol');
  sel.innerHTML = symbolEl.innerHTML;
  sel.value = md.symbol;
  sel.disabled = !manifest;
  sel.onchange = fillSpreadInput;
  fillSpreadInput();
  $<HTMLInputElement>('#nt-start').value = toLocalInput(md.bid[cursor].t, state.zone, rule);
  $<HTMLInputElement>('#nt-balance').value = String(state.test?.initialBalance ?? DEFAULT_BALANCE);
  $<HTMLInputElement>('#nt-leverage').value = String(state.test?.leverage ?? DEFAULT_LEVERAGE);
  const src = $<HTMLSelectElement>('#nt-source');
  src.value = state.test?.source === 'mt4' ? 'mt4' : 'virtual';
  // MT5 の口座（EA が書いたもの）を足す
  ntAccounts = [];
  src.querySelectorAll('option[value^="mt5:"]').forEach((o) => o.remove());
  void mt5AccountList().then((list) => {
    ntAccounts = list;
    for (const a of list) src.add(new Option(`MT5 の取引（${mt5Label(a)}・口座 ${a.login}）`, `mt5:${a.login}`));
    if (!list.length) return;
    const cur = `mt5:${state.mt4?.account}`;
    if (src.value === 'mt4' && state.mt4?.account && list.some((a) => a.login === state.mt4!.account)) src.value = cur;
    hint();
  });
  const hint = () =>
    ($('#nt-source-hint').textContent =
      src.value === 'virtual'
        ? ''
        : '記録の時刻にポジションが建ち、記録の価格・損益で決済されます。残高・口座履歴・成績は' + (src.value === 'mt4' ? ' MT4' : 'この MT5 の口座') + 'の取引だけになります。自分では注文できません' +
          (src.value.startsWith('mt5:') ? '。チャートの価格は TitanFX のままです。MT4（TitanFX）の取引・札とは混ざりません' : state.mt4 ? '' : '。MT4 履歴は、始めたあとに「MT4 履歴」タブで読み込んでも大丈夫です（開始日時より後に決済した取引が入ります）'));
  src.onchange = () => {
    hint();
    const five = ntAccounts.find((a) => src.value === `mt5:${a.login}`);
    if (five) {
      // 初期資金は入金の額。開始日時は口座の初めごろ（まだ取引が無ければ 1 日前）
      $<HTMLInputElement>('#nt-balance').value = String(five.deposit || five.balance);
      $<HTMLInputElement>('#nt-leverage').value = String(five.leverage);
      if (($<HTMLSelectElement>('#nt-symbol').value || md.symbol) === 'xauusd') $<HTMLInputElement>('#nt-spread').value = '0.9';
      const opens = state.mt4?.account === five.login ? state.mt4.trades.map((x) => serverToUtc(x.openServer, rule)) : [];
      $<HTMLInputElement>('#nt-start').value = toLocalInput((opens.length ? Math.min(...opens) : md.bid[md.bid.length - 1].t) - 86_400_000, state.zone, rule);
      return;
    }
    // MT4 の取引にしたら、開始日時をその銘柄の最初の取引の 1 日前にする
    if (src.value !== 'mt4') return;
    const sym = $<HTMLSelectElement>('#nt-symbol').value || md.symbol;
    const opens = mt4All().filter((x) => x.symbol.toLowerCase() === sym).map((x) => mt4ToUtc(x.openServer));
    if (opens.length) $<HTMLInputElement>('#nt-start').value = toLocalInput(Math.min(...opens) - 86_400_000, state.zone, rule);
  };
  hint();
  $('#nt-error').textContent = '';
  $<HTMLDialogElement>('#newtest-dialog').showModal();
}

async function startTest(symbol: string, start: number, balance: number, leverage: number, spread: number, source: 'virtual' | 'mt4' = 'virtual'): Promise<string | null> {
  setPlaying(false);
  if (symbol !== md?.symbol || md.indexAtOrBefore(start) < 0 || start > md.bid[md.bid.length - 1].t || start < md.bid[0].t) {
    await openSymbol(symbol, start);
  }
  const idx = md.indexAtOrBefore(start);
  if (idx < 0) return 'その日時より前のデータがありません';
  state.symbol = md.symbol;
  symbolEl.value = md.symbol;
  symbolMenu.refresh();
  const t = md.bid[idx].t;
  state.cursor = t;
  cursor = idx;
  state.test = {
    startTime: t,
    initialBalance: balance,
    leverage,
    baseline: { time: t, balance, history: [{ kind: 'balance', ticket: 1, time: t, amount: balance, comment: 'Deposit' }], nextTicket: 2 },
    actions: [],
    // ほかの銘柄は今の検証の値（無ければ初期値）を引き継ぎ、選んだ銘柄だけ入力した値にする
    spreadPips: { ...DEFAULT_SPREAD_PIPS, ...state.test?.spreadPips, [md.symbol]: spread },
    ...(source === 'mt4' ? { source } : {}),
  };
  mt4AccountCache = null;
  applySpread();
  runner = null;
  freshRunner();
  renderChart(true);
  scrollToNow();
  refresh();
  updateStatus();
  save(true);
  // MT4 の取引の検証で、まだ履歴が無ければ、MT4 が自動で書き出す履歴を読み込む
  if (source === 'mt4' && !state.mt4) void startMt4Auto();
  return null;
}

$('#nt-start-btn').addEventListener('click', async () => {
  const start = fromLocalInput($<HTMLInputElement>('#nt-start').value, state.zone, rule);
  const balance = Number($<HTMLInputElement>('#nt-balance').value);
  const leverage = Number($<HTMLInputElement>('#nt-leverage').value);
  const spread = Number($<HTMLInputElement>('#nt-spread').value);
  if (!Number.isFinite(start)) return void ($('#nt-error').textContent = '開始日時を入力してください');
  if (!(balance > 0) || !(leverage >= 1)) return void ($('#nt-error').textContent = '初期資金とレバレッジを確認してください');
  if (!(spread >= 0)) return void ($('#nt-error').textContent = 'スプレッドを確認してください（0 以上）');
  // 仮想の取引をしていれば、始めると消えるので確かめる（2026-12-25 に、押し間違えて 469 件の操作の検証が消えた。控えから戻した）
  const done = account.history.filter((h) => h.kind !== 'balance').length;
  const holding = account.positions.length + account.orders.length;
  if (!mt4Mode() && (test().actions.length > 0 || done + holding > 0)) {
    const at = formatTimeWithWeekday(state.cursor, state.zone, rule);
    const now = `決済した取引 ${done} 件${holding ? `・保有中と待機中 ${holding} 件` : ''}・リプレイの時刻 ${at}`;
    if (!confirm(`「${currentMeta().name}」の今の検証が消えます（図形は残ります）。\n${now}\n\n消して、新しい検証を始めますか？`)) return;
  }
  const srcValue = $<HTMLSelectElement>('#nt-source').value;
  const five = ntAccounts.find((a) => srcValue === `mt5:${a.login}`);
  const source = srcValue === 'mt4' || five ? 'mt4' : 'virtual';
  // 口座を変えるときは、前の口座の履歴を残さない（MT5 と MT4 を混ぜない）
  if (five ? state.mt4?.account !== five.login : state.mt4?.account) {
    state.mt4 = five ? { fileName: 'MT5 から自動', trades: [], offsetHours: 0, matched: 0, checked: 0, bySymbol: {}, auto: true, account: five.login, label: mt5Label(five) } : null;
    state.prop = undefined;
    historyMtime = 0;
    mt4Changed();
  }
  const err = await startTest($<HTMLSelectElement>('#nt-symbol').value || md.symbol, start, balance, leverage, spread, source);
  // 新しい検証は決めた日時から始めるので、最新まで進まないようにライブも「いつもライブ」も外す
  if (err) $('#nt-error').textContent = err;
  else {
    if (five) {
      setMt5Account(five, balance, Date.now());
      await pollHistory(true);
    }
    renderProp();
    refresh();
    renderTerminal(true);
    setLive(false);
    if (state.alwaysLive) {
      state.alwaysLive = undefined;
      toast('新しい検証を始めたので「いつもライブ」を解除しました');
    }
    syncAlwaysLive();
    save(true);
  }
  if (!err) $<HTMLDialogElement>('#newtest-dialog').close();
});


// ---------------- MT4 の取引履歴 ----------------
// 記録の時刻・価格のまま表示する（R2）。ローソク足を進めると、記録どおりにエントリー・決済が現れる。

/**
 * 時刻のずれを決めるのに要る、照らし合わせた価格の数（建値・決済で 1 つずつ）。
 * 2026-11-25 に、USDCAD の取引 1 件の建値だけ（決済の前）で -2 時間と決めて覚え続け、チャートの違う所に出た
 * （その時刻の足がまだ無く 0 時間は照らせず、2 時間前の足にたまたま価格が収まった）
 */
const MIN_OFFSET_CHECKS = 6;

/**
 * 今の銘柄の時刻のずれ。まだ判定していなければ（数が足りなければ）、ほかの銘柄で判定した値（同じブローカーなら同じはず）。
 * どれも無ければ 0（EA の取引履歴はサーバー時刻のまま）
 */
function mt4Offset() {
  const m = state.mt4;
  // EA が書く履歴（MT4 から自動）は、いつもサーバー時刻のままなので判定しない（たまたまで違うずれに決まることが無いように。2026-11-25）
  if (m?.auto) return { hours: 0, matched: 0, checked: 0, detected: false };
  const ok = (d: { checked: number } | undefined) => !!d && d.checked >= MIN_OFFSET_CHECKS;
  const d = m?.bySymbol?.[md.symbol];
  if (ok(d)) return { ...d!, detected: true };
  const other = Object.values(m?.bySymbol ?? {})
    .filter(ok)
    .sort((a, b) => b.checked - a.checked)[0];
  return { hours: other?.hours ?? 0, matched: 0, checked: 0, detected: false };
}

/** 数が足りずに判定しなかった銘柄と、そのときの取引の数（同じ数のうちは読み込み直さない） */
const offsetTried = new Map<string, number>();

function mt4ToUtc(server: number): number {
  return serverToUtc(server, rule) + mt4Offset().hours * 3_600_000;
}

/**
 * 今の銘柄の取引で時刻のずれを判定する（まだなら）。取引の期間の価格データも読み込む。
 * 価格データが無くて判定できなければ null
 */
async function detectMt4ForSymbol(): Promise<{ hours: number; matched: number; checked: number } | null> {
  const m = state.mt4;
  if (!m || m.auto) return null;
  const saved = m.bySymbol?.[md.symbol];
  if (saved && saved.checked >= MIN_OFFSET_CHECKS) return saved;
  const mine = mt4Trades();
  if (!mine.length) return null;
  const n = mine.length * 2 - mine.filter((t) => t.closeServer === null).length;
  if (offsetTried.get(md.symbol) === n) return null;
  const opens = mine.map((t) => serverToUtc(t.openServer, rule));
  const closes = mine.map((t) => (t.closeServer === null ? NaN : serverToUtc(t.closeServer, rule))).filter(Number.isFinite);
  // 判定には新しい方の取引の期間だけを読み込む（読み込める月数に上限があるため）。終わったら今の時刻の辺りに戻す
  const last = Math.max(...opens, ...closes);
  await ensureWindow(Math.max(Math.min(...opens), last - HISTORY_LIMIT) - 86_400_000, last + 86_400_000);
  const det = detectOffsetHours(mine, (sv) => serverToUtc(sv, rule), priceLookup, spec.pip);
  if (state.cursor) await ensureLoaded(state.cursor - 62 * 86_400_000, state.cursor);
  // 少ない数では決めない（たまたま別の時刻の足に収まることがある）。ほかの銘柄の値か 0 を使う
  if (det.checked < MIN_OFFSET_CHECKS) {
    offsetTried.set(md.symbol, n);
    if (saved) delete m.bySymbol![md.symbol];
    mt4EventCache = null;
    return null;
  }
  const result = { hours: det.hours, matched: det.matched, checked: det.checked };
  (m.bySymbol ??= {})[md.symbol] = result;
  m.offsetHours = det.hours;
  mt4EventCache = null;
  return result;
}

/** state.mt4 を変えたら増やす（計算し直しの目印。決済しただけでは件数が変わらないため） */
let mt4Rev = 0;
function mt4Changed() {
  mt4Rev++;
  mt4EventCache = null;
}

/** サーバー時刻の月（"2026-10"） */
const serverMonth = (server: number) => new Date(server).toISOString().slice(0, 7);

/**
 * 使う MT4 の取引（全銘柄）。月を決めてあれば、その月に決済した取引と、その月の終わりまでに建てて保有中の取引だけ
 * （月はサーバー時刻。MT4 のレポートの期間と同じ）
 */
function mt4All(): Mt4Trade[] {
  const m = state.mt4;
  if (!m) return [];
  if (!m.month) return m.trades;
  return m.trades.filter((t) => (t.closeServer !== null ? serverMonth(t.closeServer) === m.month : serverMonth(t.openServer) <= m.month!));
}

/** 履歴に含まれる月（決済した月。新しい順） */
function mt4Months(): string[] {
  return [...new Set((state.mt4?.trades ?? []).map((t) => serverMonth(t.closeServer ?? t.openServer)))].sort().reverse();
}

const monthLabel = () => (state.mt4?.month ? ` ・ ${state.mt4.month.replace('-', ' 年 ')} 月の取引` : '');

function mt4Trades(): Mt4Trade[] {
  return mt4All().filter((t) => t.symbol.toLowerCase() === md.symbol);
}

const priceLookup: PriceLookup = {
  bar(utc) {
    const t = Math.floor(utc / 60_000) * 60_000;
    const j = md.indexAtOrBefore(t);
    return j >= 0 && md.bid[j].t === t ? { bid: md.bid[j], ask: md.ask[j] } : null;
  },
};

let mt4EventCache: { key: string; events: { t: number; label: string }[] } | null = null;

/** エントリー・決済が起きる 1 分足の時刻（昇順） */
function mt4Events() {
  const key = `${md.symbol}:${mt4Rev}:${state.mt4?.month}:${mt4Offset().hours}`;
  if (mt4EventCache?.key === key) return mt4EventCache.events;
  const minute = (t: number) => Math.floor(t / 60_000) * 60_000;
  const events: { t: number; label: string }[] = [];
  for (const t of mt4Trades()) {
    events.push({ t: minute(mt4ToUtc(t.openServer)), label: `${mt4Name()} #${t.ticket} ${t.side} エントリー` });
    if (t.closeServer !== null) events.push({ t: minute(mt4ToUtc(t.closeServer)), label: `${mt4Name()} #${t.ticket} 決済（${formatMoney(t.profit + t.swap + t.commission)}）` });
  }
  events.sort((a, b) => a.t - b.t);
  mt4EventCache = { key, events };
  return events;
}

/** その 1 分足で起きた MT4 のエントリー・決済 */
function mt4EventsIn(barT: number): string[] {
  const ev = mt4Events();
  if (!ev.length) return [];
  const i = lastLE(
    ev.map((e) => e.t),
    barT,
  );
  const out: string[] = [];
  for (let j = i; j >= 0 && ev[j].t === barT; j--) out.unshift(ev[j].label);
  return out;
}

function mt4Rows(): Mt4Row[] {
  const end = md.bid[cursor].t + 60_000;
  return mt4Trades().map((t) => {
    const openUtc = mt4ToUtc(t.openServer);
    const closeUtc = t.closeServer === null ? null : mt4ToUtc(t.closeServer);
    const status = openUtc >= end ? 'wait' : closeUtc !== null && closeUtc < end ? 'closed' : 'open';
    let floating: number | null = null;
    if (status === 'open') {
      const now = t.side === 'buy' ? md.bid[cursor].c : md.ask[cursor].c;
      floating = (now - t.openPrice) * (t.side === 'buy' ? 1 : -1) * t.lots * spec.contract * jpyRate(cursor);
    }
    const m = matchTrade(t, mt4ToUtc, priceLookup, spec.pip);
    return {
      ticket: t.ticket,
      deal: t.deal,
      side: t.side,
      lots: t.lots,
      openUtc,
      openPrice: t.openPrice,
      sl: t.sl,
      tp: t.tp,
      closeUtc,
      closePrice: t.closePrice,
      swap: t.swap,
      commission: t.commission,
      profit: t.profit,
      status,
      floating,
      matchOpen: m.open,
      matchClose: m.close,
    } satisfies Mt4Row;
  });
}

function mt4View() {
  if (!state.mt4) return null;
  const rows = mt4Rows();
  return {
    name: mt4Name(),
    open: rows
      .filter((r) => r.status === 'open')
      .map((r) => ({ ticket: r.ticket, side: r.side, lots: r.lots, openTime: r.openUtc, openPrice: r.openPrice, sl: r.sl, tp: r.tp })),
    closed: rows
      .filter((r) => r.status === 'closed')
      .map((r) => ({
        kind: 'trade' as const,
        ticket: r.ticket,
        symbol: md.symbol.toUpperCase(),
        side: r.side,
        lots: r.lots,
        openTime: r.openUtc,
        openPrice: r.openPrice,
        sl: r.sl,
        tp: r.tp,
        closeTime: r.closeUtc!,
        closePrice: r.closePrice!,
        profit: r.profit,
        reason: 'manual' as const,
        comment: '',
      })),
  };
}

/** from〜to（UTC）の価格データが無ければ読み込む（上限の月数まで）。表示も描き直す */
async function ensureLoaded(from: number, to: number) {
  await ensureWindow(from, to);
  renderChart(true, true);
  updateStatus();
}

/** 1 分足で読み込むインジケーター用の過去データの上限（H1 より短い時間足。読み込める月数の上限から、今の月と次の月の分を除く） */
const HISTORY_LIMIT = (MAX_MONTHS - 2) * 30 * 86_400_000;
/** H1 以上の時間足のインジケーター用の過去データの上限（1 時間足で持つので軽い） */
const HOURLY_LIMIT = 5 * 365 * 86_400_000;
let loadingHistory = false;

// ---- H1 以上の時間足の過去（読み込んでいる 1 分足より前） ----
// 日足・週足の SMA(200) などには何年分もの足が要る。1 分足で持つとメモリを食い、時間足を変えるたびに
// まとめ直すのも重いので、月ごとに 1 時間足にまとめて持つ（1 分足は捨てる）。
// H4・D1・W1・MN の区切り（サーバー時刻の正時）は 1 時間足の区切りと重なるので、1 時間足からまとめても同じ足になる。

/** `${銘柄}:${月}` → その月の 1 時間足（Bid） */
const hourlyCache = new Map<string, Bar[]>();

/** 読み込んでいる 1 分足の範囲の前に続く 1 時間足（月がつながっている分だけ） */
function hourlyBefore(): Bar[] {
  const [lo] = md.windowRange;
  const parts: Bar[][] = [];
  for (let i = lo - 1; i >= 0; i--) {
    const h = hourlyCache.get(`${md.symbol}:${md.months[i]}`);
    if (!h) break;
    parts.unshift(h);
  }
  const start = md.bid.length ? md.bid[0].t : Infinity;
  return parts.flat().filter((b) => b.t < start);
}

/**
 * 1 分足からまとめた足の前に、1 時間足の過去をまとめた足を付ける（H1 以上の時間足だけ）。
 * 過去の足の starts（1 分足の位置）は負の数にする（1 分足の範囲の外。lastLE で今の足を探すのには使わない）
 */
function withHistory(agg: Aggregated, tf: Timeframe): Aggregated {
  if (TIMEFRAMES[tf] < 60) return agg;
  const hourly = hourlyBefore();
  if (!hourly.length) return agg;
  const past = aggregateWithIndex(hourly, tf, rule).bars;
  // 1 分足の範囲の始まりをまたぐ足（日足・月足など）は 1 本にまとめる
  if (past.length && agg.bars.length && past[past.length - 1].t === agg.bars[0].t) {
    const a = past.pop()!;
    const b = agg.bars[0];
    agg.bars[0] = { t: b.t, o: a.o, h: Math.max(a.h, b.h), l: Math.min(a.l, b.l), c: b.c };
  }
  return { bars: [...past, ...agg.bars], starts: [...past.map((_, i) => i - past.length), ...agg.starts] };
}

/** from（UTC）から 1 分足の範囲の前までの月を、1 時間足にして持つ。足したら true */
async function loadHourly(from: number): Promise<boolean> {
  const [lo] = md.windowRange;
  const symbol = md.symbol;
  const want: string[] = [];
  for (let i = Math.max(0, md.monthIndexOf(from)); i < lo; i++) if (!hourlyCache.has(`${symbol}:${md.months[i]}`)) want.push(md.months[i]);
  if (!want.length) return false;
  // 一度に読むのは数か月ずつ（1 分足を長く持たないように）。新しい月から
  for (let end = want.length; end > 0; end -= 6) {
    const chunk = want.slice(Math.max(0, end - 6), end);
    const { bid } = await loadMonths(symbol, chunk, md.digits);
    for (const m of chunk) {
      const lo = Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1);
      const hi = Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1);
      hourlyCache.set(`${symbol}:${m}`, aggregateWithIndex(bid.filter((b) => b.t >= lo && b.t < hi), 'H1', rule).bars);
    }
    if (md.symbol !== symbol) return false;
  }
  return true;
}

/**
 * 表示しているチャートのインジケーターに必要な分だけ、前のデータを読み込む。
 * 例: 日足の SMA(200) には 200 日分の足が要る。足りないと線が途中から始まったり、
 * EMA が MT4 と違う値になったりする（EMA は初めの値の影響が残るので、期間の 3 倍を見る）。
 * 週末など足の無い時間があるので 1.5 倍の期間を見る。
 * H1 より短い時間足は 1 分足で（最大 28 か月）、H1 以上は 1 時間足で（最大 5 年）持つ。
 */
async function ensureIndicatorHistory() {
  if (!manifest || loadingHistory || !md.hasEarlier) return;
  let needMinute = 0;
  let needHourly = 0;
  for (const p of visiblePanes()) {
    const cfg = indicatorsFor(p.tf);
    const bars = Math.max(
      0,
      ...cfg.ma.filter((m) => m.enabled).map((m) => (m.type === 'ema' ? m.period * 3 : m.period)),
      ...cfg.rci.flatMap((r) => (r.enabled ? r.lines.filter((l) => l.enabled).map((l) => l.period) : [])),
      cfg.macd?.enabled ? Math.max(cfg.macd.fast, cfg.macd.slow) * 3 + cfg.macd.signal : 0,
    );
    const span = (bars + 20) * TIMEFRAMES[p.tf] * 60_000 * 1.5;
    if (TIMEFRAMES[p.tf] < 60) needMinute = Math.max(needMinute, span);
    else needHourly = Math.max(needHourly, span);
  }
  const now = md.bid[cursor].t;
  if (traveling) return;
  loadingHistory = true;
  try {
    const from = now - Math.min(needMinute, HISTORY_LIMIT);
    if (needMinute && md.bid[0].t > from) await ensureLoaded(from, now);
    if (needHourly && (await loadHourly(now - Math.min(needHourly, HOURLY_LIMIT)))) {
      dataChanged();
      renderChart(true, true);
    }
  } finally {
    loadingHistory = false;
  }
}

async function readText(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  // MT4 のレポートは UTF-16 のことがある
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

async function loadMt4File(file: File) {
  if (state.mt4?.account) return toast('MT5 の口座のプロジェクトには、ほかの履歴を読み込めません');
  const trades = parseHistoryFile(file.name, await readText(file));
  if (!trades.length) return toast('取引が見つかりませんでした（詳細レポートの .htm か、R_ExportHistory.mq4 の .csv を選んでください）');
  state.mt4 = { fileName: file.name, trades, offsetHours: 0, matched: 0, checked: 0, bySymbol: {}, month: state.mt4?.month };
  mt4Changed();
  const mine = mt4Trades();
  const det = await detectMt4ForSymbol();
  state.terminalTab = 'mt4';
  const symbols = [...new Set(trades.map((t) => t.symbol))].join(', ');
  // MT4 の取引の口座なら、検証を始める前に決済した取引は入らないことを知らせる
  const before = mt4Mode() ? trades.filter((t) => t.closeServer !== null && mt4ToUtc(t.closeServer) < test().startTime).length : 0;
  if (before) {
    toast(`${trades.length} 件を読み込みました。うち ${before} 件は検証の開始日時より前に決済した取引なので、口座には入りません（入れるには「新しい検証」で開始日時を前にしてください）`);
    refresh();
    renderTerminal(true);
    save(true);
    return;
  }
  toast(
    !mine.length
      ? `${trades.length} 件を読み込みましたが、${md.symbol.toUpperCase()} の取引はありません（含まれる銘柄: ${symbols}）。その銘柄を開くと表示し、時刻のずれもそのとき判定します`
      : det
        ? `${trades.length} 件を読み込みました（${md.symbol.toUpperCase()} は ${mine.length} 件）。時刻のずれ ${det.hours} 時間`
        : `${trades.length} 件を読み込みました（${md.symbol.toUpperCase()} は ${mine.length} 件）。その期間の価格データが無いため、時刻のずれは判定できませんでした`,
  );
  refresh();
  renderTerminal(true);
  save(true);
}

// ---- 過去の取引を見る（読み込んでいる範囲より前の取引） ----
// 価格データは今の時刻の辺りだけを持つ（MAX_MONTHS）。それより前の取引を行のダブルクリックで選んだときは、
// その取引の辺りの月の 1 分足だけを別に読み込んでチャートに見せる（リプレイの時刻・口座・注文はそのまま）。
// Esc・再生・1 本進む/戻る・注文・ライブ・移動で、元の見え方に戻る

let peek: { bid: Bar[]; lo: number; hi: number; ticket: number; views: Map<ChartPane, { anchor: number | null; spacing: number }> } | null = null;
let peekLoading = false;
/** 過去の取引を見るために読んだ月の 1 分足（使った順に 8 か月まで。同じ辺りの取引を続けて見るときや、行にマウスを乗せて先に読んだ分を使う） */
const peekCache = new Map<string, Promise<Bar[]>>();
const PEEK_CACHE_MONTHS = 8;
/** 過去の取引を見る操作の番号（読み込み中に別の取引を選んだら、前の結果は使わない） */
let peekSeq = 0;

function peekMonth(month: string): Promise<Bar[]> {
  const key = `${md.symbol}:${month}`;
  let p = peekCache.get(key);
  if (p) peekCache.delete(key);
  else p = loadMonths(md.symbol, [month], md.digits).then((r) => r.bid);
  peekCache.set(key, p);
  p.catch(() => peekCache.delete(key));
  while (peekCache.size > PEEK_CACHE_MONTHS) peekCache.delete(peekCache.keys().next().value!);
  return p;
}

/**
 * 見せるのは取引の 5 日前〜10 日後の足だけ（月ごと全部渡すと、M1 で 6 万本にもなり、RCI などの計算で 1 秒以上かかった）。
 * 左端まで動かすと前を足す
 */
const PEEK_BEFORE = 5 * 86_400_000;
const PEEK_AFTER = 10 * 86_400_000;

/** 取引 from〜to（UTC）を見るときに読む月（リプレイの時刻の月まで） */
function peekRange(from: number, to: number): [number, number] {
  const lo = md.monthIndexOf(from - PEEK_BEFORE);
  const hi = Math.min(md.monthIndexOf(to + PEEK_AFTER), md.monthIndexOf(md.bid[cursor].t));
  return [lo, Math.max(lo, hi)];
}

async function peekMonths(lo: number, hi: number): Promise<Bar[]> {
  const parts = await Promise.all(md.months.slice(lo, hi + 1).map(peekMonth));
  // リプレイの時刻より先の足は見せない
  const now = md.bid[cursor].t;
  return parts.flat().filter((b) => b.t <= now);
}

/** 行にマウスを乗せたとき: 読み込んでいる範囲より前の取引なら、その辺りの月を先に読んでおく（ダブルクリックしたらすぐ出せるように） */
function prefetchTrade(from: number, to: number) {
  if (!md.bid.length || from >= md.bid[0].t) return;
  const [lo, hi] = peekRange(from, to);
  for (const m of md.months.slice(lo, hi + 1)) void peekMonth(m);
}

/** from〜to（UTC）の取引を、その辺りの 1 分足で見せる */
async function enterPeek(ticket: number, from: number, to: number) {
  const seq = ++peekSeq;
  const [lo, hi] = peekRange(from, to);
  const banner = $('#peek-banner');
  banner.querySelector('span')!.textContent = `#${ticket} を読み込み中…`;
  banner.hidden = false;
  const bid = (await peekMonths(lo, hi)).filter((b) => b.t >= from - PEEK_BEFORE && b.t <= to + PEEK_AFTER);
  if (seq !== peekSeq) return false;
  if (!bid.length) {
    banner.hidden = !peek;
    return false;
  }
  const views = peek?.views ?? new Map(visiblePanes().map((p) => [p, p.viewState()]));
  peek = { bid, lo, hi, ticket, views };
  dataChanged();
  renderChart(true);
  banner.querySelector('span')!.textContent = `#${ticket} を表示中（${formatTime(from, state.zone, rule).slice(0, 10)}）。リプレイの時刻はそのまま`;
  banner.hidden = false;
  return true;
}

/** 見ている過去の取引から、元の見え方（リプレイの時刻）に戻る */
function exitPeek() {
  // 読み込み中の分も使わない
  peekSeq++;
  if (!peek) {
    $('#peek-banner').hidden = true;
    return;
  }
  const views = peek.views;
  peek = null;
  $('#peek-banner').hidden = true;
  dataChanged();
  renderChart(true);
  for (const p of visiblePanes()) {
    const v = views.get(p);
    if (v) p.renderAt(v.anchor, v.spacing);
  }
}

/** 過去の取引を見ている間に左端まで動かした: 前の 10 日を足す */
async function peekEarlier() {
  if (!peek || peekLoading || !peek.bid.length) return;
  peekLoading = true;
  try {
    const now = peek;
    const first = now.bid[0].t;
    const from = first - 2 * PEEK_AFTER;
    const lo = md.monthIndexOf(from);
    const bid = (await peekMonths(lo, md.monthIndexOf(first))).filter((b) => b.t >= from && b.t < first);
    if (peek !== now || !bid.length) return;
    peek.bid = [...bid, ...now.bid];
    peek.lo = lo;
    dataChanged();
    renderChart(true, true);
  } finally {
    peekLoading = false;
  }
}

/** 行のダブルクリックで指定した取引を、リスクリワードの形でも見せるか（共通の設定の tradeRR） */
let tradeRR = true;
type TradeRR = { side: 'buy' | 'sell'; entry: number; sl: number | null; tp: number | null; closePrice: number | null };
/** 今指定している取引のリスクリワード（スイッチを入れ直したときに出し直す） */
let shownTradeRR: (TradeRR & { open: number; close: number }) | null = null;

function applyTradeRR() {
  const t = tradeRR ? shownTradeRR : null;
  for (const p of panes) p.drawings.setTradeBox(t);
}

/** 取引の辺りを見せる。読み込んでいる範囲より前なら、その辺りだけを読み込んで見せる。rr があれば建値・S/L・T/P も出す */
async function showTradeRange(ticket: number, from: number, to: number, rr?: TradeRR) {
  if (peek && from >= peek.bid[0].t && to <= peek.bid[peek.bid.length - 1].t) {
    // 今見ている過去の範囲の中の取引なら、読み直さずに動かすだけ
    peek.ticket = ticket;
    $('#peek-banner span').textContent = `#${ticket} を表示中（${formatTime(from, state.zone, rule).slice(0, 10)}）。リプレイの時刻はそのまま`;
  } else if (md.bid.length && from < md.bid[0].t) {
    if (!(await enterPeek(ticket, from, to))) return;
  } else exitPeek();
  // 縦線は見せる場所が決まってから引く（読み込み中に別の行を選んだときに、前の取引の線が残らないように）
  for (const p of panes) p.overlay.setHighlight({ openTime: from, closeTime: to });
  highlightTicket = ticket;
  highlightRange = { from, to };
  // S/L・T/P が 0 の記録は「無し」
  shownTradeRR = rr ? { ...rr, sl: rr.sl || null, tp: rr.tp || null, open: from, close: to } : null;
  applyTradeRR();
  for (const p of visiblePanes()) p.showTimeRange(from, to);
}

/**
 * 口座履歴の取引が見えるようにチャートを動かす（リプレイの時刻は動かさない。
 * 戻すと後の取引が取り消されてしまうため）
 */
async function showHistoryTrade(ticket: number, closeTime: number) {
  const h = shownAccount().history.find((x) => x.kind === 'trade' && x.ticket === ticket && x.closeTime === closeTime);
  if (!h || h.kind !== 'trade') return;
  await showTradeRange(ticket, h.openTime, h.closeTime, { side: h.side, entry: h.openPrice, sl: h.sl, tp: h.tp, closePrice: h.closePrice });
  if (!panes[0].overlay.showHistory) $('#toggle-history').click();
}

/** 矢印のクリック・行のダブルクリックで選んだ行（ターミナルを描き直しても色を付けたままにする。縦線と一緒に消える） */
let pickedRow: string | null = null;

function markPickedRow(): HTMLElement | null {
  // 前に選んだ行の色は外す（ターミナルを作り直さないときも残らないように）
  termBody.querySelectorAll('tr.row-picked').forEach((r) => r.classList.remove('row-picked'));
  const row = pickedRow ? termBody.querySelector<HTMLElement>(pickedRow) : null;
  row?.classList.add('row-picked');
  return row;
}

/**
 * チャートの矢印をクリックしたとき。その取引の行があるタブを開いて行を見せ、
 * 行をダブルクリックしたときと同じく縦線（と RR）を出す（保有中は行を見せるだけ）
 */
async function openArrowTrade(ref: ArrowRef) {
  const tab = ref.kind === 'history' ? 'history' : ref.kind === 'position' ? 'trade' : 'mt4';
  if (state.terminalTab !== tab) {
    state.terminalTab = tab;
    save();
  }
  renderTerminal(true);
  pickedRow = `tr[data-kind="${ref.kind}"][data-ticket="${ref.ticket}"]${ref.kind === 'history' ? `[data-close="${ref.close}"]` : ''}`;
  markPickedRow()?.scrollIntoView({ block: 'center' });
  if (ref.kind === 'history') await showHistoryTrade(ref.ticket, ref.close);
  else if (ref.kind === 'mt4') await jumpToTrade(ref.ticket);
}

/**
 * MT4 履歴の行をダブルクリックしたとき。
 * - もうエントリーした取引（保有中・決済済み）: リプレイの時刻は動かさず、チャートをその取引の所へ動かして縦線を引く
 * - まだの取引: エントリーする足の 1 本前まで進む（→ で進めるとエントリーが現れる）
 */
async function jumpToTrade(ticket: number) {
  const t = mt4Trades().find((x) => x.ticket === ticket);
  if (!t) return;
  const openUtc = mt4ToUtc(t.openServer);
  const now = md.bid[cursor].t;
  if (openUtc < now + 60_000) {
    // 決済がまだ先なら、今の時刻までを見せる（先の足はまだ無い）
    const closeUtc = t.closeServer === null ? now : Math.min(mt4ToUtc(t.closeServer), now);
    // 決済がまだ先なら、決済は出さない（保有中と同じ）
    const closed = t.closeServer !== null && mt4ToUtc(t.closeServer) <= now;
    await showTradeRange(ticket, openUtc, closeUtc, { side: t.side, entry: t.openPrice, sl: t.sl, tp: t.tp, closePrice: closed ? t.closePrice : null });
    return;
  }
  // 建てたばかりで、その足がまだ届いていない取引。移るとライブが外れるので待ってもらう
  if (state.alwaysLive && live) return toast('エントリーの足がまだ届いていません（1 分ほどで表示できます）');
  await travel(Math.floor(openUtc / 60_000) * 60_000 - 60_000);
}

// ---------------- EasyOrder ----------------
// 損切りの位置と、許容する損失（残高の % か金額）からロット数を計算して発注する。

function roundPrice(p: number) {
  return Number(p.toFixed(md.digits));
}

function eoCalc() {
  const e = eo();
  const bid = md.bid[cursor].c;
  const ask = md.ask[cursor].c;
  if (e.sl === null) return { ok: false, error: '損切り（S/L）の価格を入れてください' } as const;
  const ref = e.mode === 'market' ? bid : (e.entry ?? bid);
  const side: Side = e.sl < ref ? 'buy' : 'sell';
  const entry = e.mode === 'market' ? (side === 'buy' ? ask : bid) : ref;
  const type: 'market' | PendingType =
    e.mode === 'market' ? 'market' : side === 'buy' ? (entry < ask ? 'buylimit' : 'buystop') : entry > bid ? 'selllimit' : 'sellstop';
  const rate = jpyRate(cursor);
  const riskJpy = e.riskUnit === 'pct' ? (account.balance * e.risk) / 100 : e.risk;
  const lots = lotsForRisk({ riskJpy, entry, sl: e.sl, contract: spec.contract, rate, step: spec.lotStep });
  const dir = side === 'buy' ? 1 : -1;
  const slPips = ((e.sl - entry) * dir) / spec.pip;
  const tpPips = e.tp === null ? null : ((e.tp - entry) * dir) / spec.pip;
  let error: string | null = null;
  if (!Number.isFinite(rate)) error = '円に換算できません（USDJPY のデータが必要です）';
  else if (lots < spec.lotStep) error = `最小ロット（${spec.lotStep}）でも損失が指定を超えます。S/L を近づけるか、許容する損失を増やしてください`;
  return {
    ok: true as const,
    error,
    side,
    entry,
    type,
    lots,
    riskJpy,
    loss: lossAt(lots, entry, e.sl, spec.contract, rate),
    reward: e.tp === null ? null : Math.abs(e.tp - entry) * lots * spec.contract * rate,
    rr: tpPips === null ? null : tpPips / -slPips,
    slPips,
    tpPips,
  };
}

const TYPE_JA: Record<string, string> = {
  market: '成行',
  buylimit: '買い指値',
  buystop: '買い逆指値',
  selllimit: '売り指値',
  sellstop: '売り逆指値',
};

/**
 * S/L・T/P（指値・逆指値ならエントリーも）を今の価格の近くに置く。開くたびに置き直す。
 * 離す幅は、今のチャートに見えている価格の幅の 6%（どの銘柄・時間足・拡大率でも画面の上で同じくらいの近さ）。T/P はその 2 倍（RR 2）
 */
function eoSetDefaults() {
  const e = eo();
  const bid = md.bid[cursor].c;
  const span = active.visiblePriceSpan();
  const d = Math.max(spec.pip, span ? span * 0.06 : 20 * spec.pip);
  e.entry = e.mode === 'pending' ? roundPrice(bid) : null;
  e.sl = roundPrice(bid - d);
  e.tp = e.noTp ? null : roundPrice(bid + 2 * d);
  eoApplyRR();
}

/** RR 連動のとき、T/P をエントリーから S/L の幅 × 比率の所に置く */
function eoApplyRR() {
  const e = eo();
  // T/P を置かないときは、いつも無し
  if (e.noTp) return void (e.tp = null);
  if (!e.rr || e.sl === null) return;
  const c = eoCalc();
  if (!c.ok) return;
  e.tp = roundPrice(c.entry + e.rr * (c.entry - e.sl));
}

/** RR 連動のまま T/P を動かしたら、その位置の RR（0.1 刻み）を新しい比率にする。逆側なら連動をやめる */
function eoRatioFromTp() {
  const e = eo();
  if (!e.rr) return;
  const c = eoCalc();
  if (!c.ok || e.tp === null || e.sl === null || c.entry === e.sl) return void (e.rr = null);
  const r = Math.round(((e.tp - c.entry) / (c.entry - e.sl)) * 10) / 10;
  e.rr = r > 0 ? r : null;
}

function eoPreview(): OrderPreview | null {
  const e = eo();
  if (!e.open) return null;
  eoApplyRR();
  const c = eoCalc();
  if (!c.ok) return { side: 'buy', entry: e.mode === 'pending' ? e.entry : null, sl: e.sl, tp: e.tp, labels: { entry: 'EO', sl: 'EO S/L', tp: 'EO T/P' } };
  return {
    side: c.side,
    entry: e.mode === 'pending' ? c.entry : null,
    sl: e.sl,
    tp: e.tp,
    labels: {
      entry: `EO ${TYPE_JA[c.type]} ${c.lots.toFixed(2)}`,
      sl: `EO S/L ${c.slPips.toFixed(1)}p ${formatMoney(-c.loss)}円`,
      tp: c.tpPips === null ? '' : `EO T/P ${c.tpPips.toFixed(1)}p`,
    },
  };
}

function eoRender() {
  const e = eo();
  const panel = $('#easyorder');
  const wasHidden = panel.hidden;
  panel.hidden = !e.open;
  if (wasHidden && e.open) placeEasyOrder();
  $('#easyorder-btn').setAttribute('aria-pressed', String(e.open));
  if (!e.open) return;
  const setVal = (id: string, v: number | null, digits = md.digits) => {
    const el = $<HTMLInputElement>(id);
    if (document.activeElement !== el) el.value = v === null ? '' : v.toFixed(digits);
  };
  eoApplyRR();
  for (const b of $('#eo-mode').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === e.mode));
  for (const b of $('#eo-rr').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.rr) === (e.rr ?? 0)));
  $('#eo-tp-on').setAttribute('aria-checked', String(!e.noTp));
  $('#eo-tp-row').hidden = !!e.noTp;
  $('#eo-rr-row').hidden = !!e.noTp;
  const rrVal = $<HTMLInputElement>('#eo-rr-val');
  if (document.activeElement !== rrVal) rrVal.value = e.rr ? String(e.rr) : '';
  $<HTMLSelectElement>('#eo-unit').value = e.riskUnit;
  setVal('#eo-risk', e.risk, e.riskUnit === 'pct' ? 1 : 0);
  setVal('#eo-sl', e.sl);
  setVal('#eo-tp', e.tp);
  setVal('#eo-entry', e.entry);
  $('#eo-entry-row').hidden = e.mode !== 'pending';
  for (const id of ['#eo-sl', '#eo-tp', '#eo-entry']) $<HTMLInputElement>(id).step = String(10 ** -md.digits);
  const c = eoCalc();
  const btn = $<HTMLButtonElement>('#eo-send');
  if (!c.ok) {
    $('#eo-calc').innerHTML = `<span class="err">${c.error}</span>`;
    btn.disabled = true;
    btn.textContent = '—';
    return;
  }
  $('#eo-sl-pips').textContent = `${c.slPips.toFixed(1)} pips`;
  $('#eo-tp-pips').textContent = c.tpPips === null ? '' : `${c.tpPips.toFixed(1)} pips`;
  $('#eo-entry-info').textContent = e.mode === 'pending' ? TYPE_JA[c.type] : '';
  const rr = c.rr === null ? '' : `　RR <b>${c.rr.toFixed(2)}</b>`;
  const reward = c.reward === null ? '' : `　利益 <b>${formatMoney(c.reward)}</b> 円`;
  $('#eo-calc').innerHTML =
    `ロット <b>${c.lots.toFixed(2)}</b>　損失 <b class="neg">${formatMoney(c.loss)}</b> 円（上限 ${formatMoney(c.riskJpy)}）${reward}${rr}` +
    (c.error ? `<br><span class="err">${c.error}</span>` : '');
  btn.disabled = !!c.error;
  btn.className = c.side;
  btn.textContent = `${c.side === 'buy' ? '買い' : '売り'} ${c.lots.toFixed(2)} ロット（${TYPE_JA[c.type]}）`;
}

function eoSend() {
  const e = eo();
  eoApplyRR();
  const c = eoCalc();
  if (!c.ok || c.error) return toast(c.error ?? '');
  const ok =
    c.type === 'market'
      ? act({ kind: 'market', side: c.side, lots: c.lots, sl: e.sl, tp: e.tp })
      : act({ kind: 'pending', type: c.type, price: c.entry, lots: c.lots, sl: e.sl, tp: e.tp });
  if (ok) {
    // 発注したら、注文の線と重ならないように閉じる（入力は次回のために残す）
    e.open = false;
    e.entry = null;
    refresh();
  }
}

/** EasyOrder の欄を、覚えた場所に置く（チャートの欄からはみ出さないように） */
function placeEasyOrder() {
  const panel = $('#easyorder');
  const pos = eo().pos;
  if (!pos) return;
  const area = $('#chart-area').getBoundingClientRect();
  const x = Math.max(0, Math.min(area.width - panel.offsetWidth, pos.x));
  const y = Math.max(0, Math.min(area.height - 40, pos.y));
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
}

function setupEasyOrder() {
  const e = () => eo();
  // 見出しをつかんで欄を動かす。離した場所を覚え、次からもそこに出す
  const panel = $('#easyorder');
  $('#easyorder .eo-head').addEventListener('mousedown', (ev) => {
    if ((ev.target as HTMLElement).closest('button') || ev.button !== 0) return;
    ev.preventDefault();
    const area = $('#chart-area').getBoundingClientRect();
    const start = panel.getBoundingClientRect();
    const dx = ev.clientX - start.left;
    const dy = ev.clientY - start.top;
    const move = (m: MouseEvent) => {
      e().pos = { x: Math.round(m.clientX - area.left - dx), y: Math.round(m.clientY - area.top - dy) };
      placeEasyOrder();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      save();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  window.addEventListener('resize', placeEasyOrder);
  $('#easyorder-btn').addEventListener('click', () => {
    e().open = !e().open;
    // 開くたびに、S/L・T/P を今の価格の近くに置き直す（前回の位置は使わない）
    if (e().open) eoSetDefaults();
    refresh();
  });
  $('#eo-close').addEventListener('click', () => {
    e().open = false;
    refresh();
  });
  // 成行と指値・逆指値は、押した方に切り替える（選ぶ欄を開かずに 1 回のクリックで）
  $('#eo-mode').addEventListener('click', (ev) => {
    const mode = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]')?.dataset.mode as EasyOrderState['mode'] | undefined;
    if (!mode || mode === e().mode) return;
    e().mode = mode;
    // 成行 ↔ 指値・逆指値を切り替えても、S/L・T/P は動かさない（エントリーが無ければ今の価格に置く）
    if (e().mode === 'pending' && e().entry === null) e().entry = roundPrice(md.bid[cursor].c);
    refresh();
  });
  $('#eo-unit').addEventListener('change', (ev) => {
    const unit = (ev.target as HTMLSelectElement).value as EasyOrderState['riskUnit'];
    // 単位を変えても同じ金額になるように換算する
    e().risk = unit === 'jpy' ? Math.round((account.balance * e().risk) / 100) : Math.round((e().risk / account.balance) * 1000) / 10;
    e().riskUnit = unit;
    refresh();
  });
  const bindNum = (id: string, field: 'risk' | 'sl' | 'tp' | 'entry', allowEmpty: boolean) =>
    $(id).addEventListener('change', (ev) => {
      const el = ev.target as HTMLInputElement;
      const v = el.value.trim() === '' ? null : Number(el.value);
      if (v === null && !allowEmpty) return refresh();
      if (v !== null && !Number.isFinite(v)) return refresh();
      (e() as unknown as Record<string, number | null>)[field] = v;
      refresh();
    });
  bindNum('#eo-risk', 'risk', false);
  bindNum('#eo-sl', 'sl', false);
  // T/P を打ち直したら、RR 連動の比率もそこに合わせる（消したら連動をやめる）
  $('#eo-tp').addEventListener('change', (ev) => {
    const el = ev.target as HTMLInputElement;
    const v = el.value.trim() === '' ? null : Number(el.value);
    if (v !== null && !Number.isFinite(v)) return refresh();
    e().tp = v;
    eoRatioFromTp();
    refresh();
  });
  // T/P の ON・OFF（ON に戻したら、今の S/L の幅の 2 倍の所か RR 連動の所に置く）
  $('#eo-tp-on').addEventListener('click', () => {
    const no = !e().noTp;
    e().noTp = no;
    if (no) e().tp = null;
    else {
      const c = eoCalc();
      if (c.ok && e().sl !== null) e().tp = roundPrice(c.entry + (e().rr ?? 2) * (c.entry - e().sl!));
    }
    refresh();
  });
  // RR 連動: 切 / 1 / 1.5 / 2 / 3 は押した方に、欄には好きな比率を打つ
  $('#eo-rr').addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-rr]');
    if (!b) return;
    e().rr = Number(b.dataset.rr) || null;
    refresh();
  });
  $('#eo-rr-val').addEventListener('change', (ev) => {
    const v = Number((ev.target as HTMLInputElement).value);
    e().rr = Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : null;
    refresh();
  });
  bindNum('#eo-entry', 'entry', false);
  $('#eo-send').addEventListener('click', eoSend);
  for (const p of panes)
    p.overlay.onPreviewEdit = (field, price, live) => {
      // T/P を置かないときは、T/P の線は無いので動かせない
      if (field === 'tp' && e().noTp) return;
      e()[field] = roundPrice(price);
      if (field === 'tp') eoRatioFromTp();
      // 動かしている途中は、線と EasyOrder の数値だけを描き直す（軽くするため）。離したら全部
      if (live) renderQuotes();
      else refresh();
    };
}

// ---------------- インジケーターの設定 ----------------
/** チャートごとの設定（時間足とインジケーター） */
function paneState(p: ChartPane): PaneState {
  return state.panes![p.index];
}

/** 線の太さを選ぶ欄（1〜4 px） */
function widthCell(i: number, w: number | undefined) {
  const cur = w ?? 1;
  return `<td><select data-i="${i}" data-f="width" title="線の太さ">${[1, 2, 3, 4].map((n) => `<option value="${n}" ${n === cur ? 'selected' : ''}>${n}</option>`).join('')}</select></td>`;
}

function openIndicatorDialog(cfg: IndicatorConfig = indicatorsFor(active.tf)) {
  cfg = normalizeIndicators(cfg);
  $('#ind-title').textContent = `インジケーター（${active.tf} 用 ・ ${active.tf} のチャートすべてに使う）`;
  const ma = $('#ind-ma');
  ma.innerHTML =
    '<tr><td></td><td>期間</td><td>種類</td><td>色</td><td>太さ</td></tr>' +
    cfg.ma
      .map(
        (m, i) => `<tr><td><input type="checkbox" data-i="${i}" data-f="enabled" ${m.enabled ? 'checked' : ''} /></td>
        <td><input type="number" min="1" step="1" data-i="${i}" data-f="period" value="${m.period}" /></td>
        <td><select data-i="${i}" data-f="type"><option value="sma" ${m.type === 'sma' ? 'selected' : ''}>単純（SMA）</option><option value="ema" ${m.type === 'ema' ? 'selected' : ''}>指数（EMA）</option></select></td>
        <td><input type="color" data-i="${i}" data-f="color" value="${m.color}" /></td>${widthCell(i, m.width)}</tr>`,
      )
      .join('');
  const z = cfg.zigzag!;
  const sel = (f: string, opts: [string, string][], v: string) => `<select data-zz="${f}">${opts.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  $('#ind-zz').innerHTML = `<tr><td></td><td>区切り方</td><td title="この移動平均の向きが変わるごとに波を区切る">MA 期間</td><td>MA 種類</td><td title="B: MA がその脚の端から ATR（平均の値幅）の何倍戻したら区切るか">B の倍率</td><td title="B の ATR を何本の足の平均にするか（短いと、静かな時間に ATR が縮んで小さな揺れでも区切る）">ATR 期間</td><td title="B: MA がこの本数のあいだ高値（安値）を更新しなかったら、戻した幅が小さくても区切る（横ばいになって波が終わったのを拾う。0 で使わない）">止まり（本）</td><td title="山・谷を探す足の本数（MT4 の区切り方のとき）">Depth</td><td title="この値幅（ポイント。5 桁の銘柄なら 5 = 0.5 pips）より戻ると、新しい山・谷にしない">Deviation</td><td title="山・谷の間に必要な足の本数">Backstep</td><td>色</td><td>太さ</td></tr>
    <tr><td><input type="checkbox" data-zz="enabled" ${z.enabled ? 'checked' : ''} /></td>
    <td>${sel('mode', [['ma', 'A: MA が逆を向いたら'], ['ma-atr', 'B: MA が ATR × 倍率 戻したら'], ['ma-cross', 'C: MA が逆を向き、終値も反対側'], ['mt4', 'MT4（Depth）']], z.mode ?? 'mt4')}</td>
    <td><input type="number" min="1" step="1" data-zz="maPeriod" value="${z.maPeriod ?? 20}" /></td>
    <td>${sel('maType', [['sma', 'SMA'], ['ema', 'EMA']], z.maType ?? 'sma')}</td>
    <td><input type="number" min="0" step="0.05" data-zz="atrMult" value="${z.atrMult ?? 0.2}" /></td>
    <td><input type="number" min="1" step="1" data-zz="atrPeriod" value="${z.atrPeriod ?? 100}" /></td>
    <td><input type="number" min="0" step="1" data-zz="stallBars" value="${z.stallBars ?? 10}" /></td>
    <td><input type="number" min="1" step="1" data-zz="depth" value="${z.depth}" /></td>
    <td><input type="number" min="0" step="1" data-zz="deviation" value="${z.deviation}" /></td>
    <td><input type="number" min="0" step="1" data-zz="backstep" value="${z.backstep}" /></td>
    <td><input type="color" data-zz="color" value="${z.color}" /></td>
    <td><select data-zz="width">${[1, 2, 3, 4].map((n) => `<option value="${n}" ${n === (z.width ?? 1) ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr>
    <tr><td><input type="checkbox" data-zz="compare" ${z.compare ? 'checked' : ''} /></td><td colspan="11">A・B・C を重ねて比べる（<b style="color:#f0883e">A 橙の太線</b>・<b style="color:#db61a2">B ピンク</b>・<b style="color:#39c5cf">C 水色の破線</b>。区切り方・色・太さの欄は使わない）</td></tr>`;
  $('#ind-rci-wrap').innerHTML = cfg.rci
    .map(
      (rp, k) => `<h3>RCI ${k + 1} 段目（サブウィンドウ）<label class="inline"><input class="ind-rci-on" data-k="${k}" type="checkbox" ${rp.enabled ? 'checked' : ''} /> 表示する</label><label class="inline" title="RCI が 0 付近まで戻ったかを見やすくする"><input class="ind-rci-band" data-k="${k}" type="checkbox" ${rp.band !== false ? 'checked' : ''} /> -20〜+20 に灰色の帯</label></h3>
      <table class="ind-table" id="ind-rci-${k}"><tr><td></td><td>期間</td><td>色</td><td>太さ</td></tr>${rp.lines
        .map(
          (l, i) => `<tr><td><input type="checkbox" data-i="${i}" data-f="enabled" ${l.enabled ? 'checked' : ''} /></td>
          <td><input type="number" min="2" step="1" data-i="${i}" data-f="period" value="${l.period}" /></td>
          <td><input type="color" data-i="${i}" data-f="color" value="${l.color}" /></td>${widthCell(i, l.width)}</tr>`,
        )
        .join('')}</table>`,
    )
    .join('');
  const mc = cfg.macd!;
  $('#ind-macd').innerHTML = `<h3>MACD（サブウィンドウ。RCI の下）<label class="inline"><input id="macd-on" type="checkbox" ${mc.enabled ? 'checked' : ''} /> 表示する</label><label class="inline" title="MACD − シグナルを棒で出す（プラスは緑、マイナスは赤）"><input id="macd-hist" type="checkbox" ${mc.histogram ? 'checked' : ''} /> 棒（MACD − シグナル）</label></h3>
    <table class="ind-table"><tr><td title="短い方の EMA">短期 EMA</td><td title="長い方の EMA">長期 EMA</td><td title="MACD の EMA">シグナル</td><td>MACD の色</td><td>シグナルの色</td><td>太さ</td></tr>
    <tr><td><input id="macd-fast" type="number" min="1" step="1" value="${mc.fast}" /></td>
    <td><input id="macd-slow" type="number" min="1" step="1" value="${mc.slow}" /></td>
    <td><input id="macd-signal" type="number" min="1" step="1" value="${mc.signal}" /></td>
    <td><input id="macd-color" type="color" value="${mc.macdColor}" /></td>
    <td><input id="macd-sigcolor" type="color" value="${mc.signalColor}" /></td>
    <td><select id="macd-width">${[1, 2, 3, 4].map((n) => `<option value="${n}" ${n === (mc.width ?? 1) ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr></table>`;
  const z2 = rciZoneCfg;
  $('#ind-zone').innerHTML = `<h3>RCI の 0 付近を背景で知らせる（全部の時間足・全部のチャートで共通）<label class="inline"><input id="zone-on" type="checkbox" ${z2.enabled ? 'checked' : ''} /> 知らせる</label><label class="inline" title="ライブの間に ±の内側に入ったら、音・画面・Mac の通知で知らせる（同じ足では 1 回だけ）"><input id="zone-alert" type="checkbox" ${z2.alert ? 'checked' : ''} /> 🔔 ライブで入ったら鳴らす</label></h3>
    <p class="hint">決めた時間足の RCI が ±の内側にある時間だけ、どの時間足のチャートでも背景をうっすら青く塗ります（M1 を見たまま、M15 の RCI25 が 0 付近まで戻ったのに気づけるように）。</p>
    <table class="ind-table"><tr><td>時間足</td><td>RCI の期間</td><td>± の幅</td></tr>
    <tr><td><select id="zone-tf">${(Object.keys(TIMEFRAMES) as Timeframe[]).map((tf) => `<option value="${tf}" ${tf === z2.tf ? 'selected' : ''}>${tf}</option>`).join('')}</select></td>
    <td><input id="zone-period" type="number" min="2" step="1" value="${z2.period}" /></td>
    <td><input id="zone-level" type="number" min="1" max="100" step="1" value="${z2.level}" /></td></tr></table>`;
  const dlg = $<HTMLDialogElement>('#ind-dialog');
  if (!dlg.open) dlg.showModal();
}

/** 設定の画面から「RCI の 0 付近を背景で知らせる」を読んで、全部のチャートに使う */
function applyRciZoneFromDialog() {
  const on = document.querySelector<HTMLInputElement>('#zone-on');
  if (!on) return;
  const num = (id: string, min: number, max: number, fb: number) => {
    const v = Math.round(Number($<HTMLInputElement>(id).value));
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fb;
  };
  const next: RciZoneConfig = {
    enabled: on.checked,
    tf: $<HTMLSelectElement>('#zone-tf').value,
    period: num('#zone-period', 2, 500, rciZoneCfg.period),
    level: num('#zone-level', 1, 100, rciZoneCfg.level),
    alert: $<HTMLInputElement>('#zone-alert').checked,
  };
  if (JSON.stringify(next) === JSON.stringify(rciZoneCfg)) return;
  rciZoneCfg = next;
  void saveAppSettings({ rciZone: next });
  for (const p of visiblePanes()) p.updateRciZone();
}

function readIndicatorDialog(): IndicatorConfig {
  const rows = <T extends object>(table: string, base: T[]): T[] =>
    base.map((b, i) => {
      const out = { ...b } as Record<string, unknown>;
      document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`${table} [data-i="${i}"]`).forEach((el) => {
        const f = el.dataset.f!;
        out[f] =
          el instanceof HTMLInputElement && el.type === 'checkbox'
            ? el.checked
            : f === 'period'
              ? Math.max(1, Math.round(Number(el.value)))
              : f === 'width'
                ? Math.max(1, Math.min(4, Number(el.value)))
                : el.value;
      });
      return out as T;
    });
  const cur = indicatorsFor(active.tf);
  const zv = (f: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`#ind-zz [data-zz="${f}"]`)!;
  const zn = (f: string, min: number, fallback: number) => {
    const v = Math.round(Number(zv(f).value));
    return Number.isFinite(v) ? Math.max(min, v) : fallback;
  };
  const z0 = cur.zigzag!;
  const m0 = cur.macd!;
  const mn = (id: string, fallback: number) => {
    const v = Math.round(Number($<HTMLInputElement>(id).value));
    return Number.isFinite(v) && v >= 1 ? Math.min(500, v) : fallback;
  };
  return {
    macd: {
      enabled: $<HTMLInputElement>('#macd-on').checked,
      histogram: $<HTMLInputElement>('#macd-hist').checked,
      fast: mn('#macd-fast', m0.fast),
      slow: mn('#macd-slow', m0.slow),
      signal: mn('#macd-signal', m0.signal),
      macdColor: $<HTMLInputElement>('#macd-color').value,
      signalColor: $<HTMLInputElement>('#macd-sigcolor').value,
      width: Math.max(1, Math.min(4, Number($<HTMLSelectElement>('#macd-width').value))),
    },
    zigzag: {
      // 「重ねて比べる」に入れたら、左のチェックが無くても出す
      enabled: (zv('enabled') as HTMLInputElement).checked || (zv('compare') as HTMLInputElement).checked,
      mode: zv('mode').value as ZigzagMode,
      compare: (zv('compare') as HTMLInputElement).checked,
      atrMult: (() => {
        const v = Number(zv('atrMult').value);
        return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : (z0.atrMult ?? 0.2);
      })(),
      atrPeriod: zn('atrPeriod', 1, z0.atrPeriod ?? 100),
      stallBars: zn('stallBars', 0, z0.stallBars ?? 10),
      maPeriod: zn('maPeriod', 1, z0.maPeriod ?? 20),
      maType: zv('maType').value as 'sma' | 'ema',
      depth: zn('depth', 1, z0.depth),
      deviation: zn('deviation', 0, z0.deviation),
      backstep: zn('backstep', 0, z0.backstep),
      color: zv('color').value,
      width: Math.max(1, Math.min(4, Number(zv('width').value))),
    },
    ma: rows('#ind-ma', cur.ma),
    rci: cur.rci.map((rp, k) => ({
      enabled: document.querySelector<HTMLInputElement>(`.ind-rci-on[data-k="${k}"]`)!.checked,
      band: document.querySelector<HTMLInputElement>(`.ind-rci-band[data-k="${k}"]`)!.checked,
      lines: rows(`#ind-rci-${k}`, rp.lines),
    })),
  };
}

/** 時間足の設定を変えて、その時間足のチャートに反映する */
function applyIndicators(tfs: string[], cfg: IndicatorConfig) {
  for (const tf of tfs) state.indicatorSets![tf] = structuredClone(cfg);
  for (const p of panes) if (tfs.includes(p.tf)) p.indicators.setConfig(indicatorsFor(p.tf));
  save();
  void ensureIndicatorHistory();
}

// ---------------- 図形の色（時間足ごと） ----------------
function openColorDialog(colors: Record<string, string>, widths: Partial<Record<string, number>> = state.lineWidths ?? {}) {
  $('#color-table').innerHTML = (Object.keys(TIMEFRAMES) as Timeframe[])
    .map((tf) => `<tr><td>${tf}</td><td><input type="color" data-tf="${tf}" value="${colors[tf] ?? DEFAULT_TF_COLORS[tf]}" /></td></tr>`)
    .join('');
  const opts = (v: number) => [1, 2, 3, 4].map((n) => `<option value="${n}" ${n === v ? 'selected' : ''}>${n}</option>`).join('');
  $('#width-table').innerHTML = (Object.keys(DRAWING_LABELS) as DrawingKind[])
    .filter((k) => k !== 'stamp')
    .map((k) => `<tr><td>${DRAWING_LABELS[k]}</td><td><select data-kind="${k}">${opts(widths[k] ?? defaultLineWidth(k))}</select></td></tr>`)
    .join('');
  const dlg = $<HTMLDialogElement>('#color-dialog');
  if (!dlg.open) dlg.showModal();
}

// ---------------- フィボナッチの水準 ----------------
type FiboKind = 'fibo' | 'fiboexp';
const DEFAULT_LEVELS: Record<FiboKind, readonly number[]> = { fibo: FIBO_LEVELS, fiboexp: FIBO_EXP_LEVELS };
const levelsOf = (k: FiboKind) => state.fiboLevels?.[k] ?? DEFAULT_LEVELS[k];

function levelRow(v: number | '') {
  return `<tr><td><input type="number" step="any" value="${v}" /></td><td><button type="button" title="この水準を消す">✕</button></td></tr>`;
}

// ---------------- 設定（5 つの画面をタブで切り替える） ----------------
type SettingsTab = 'ind' | 'color' | 'levels' | 'tpl' | 'keys' | 'notify';
const SETTINGS_DIALOG: Record<SettingsTab, { dialog: string; apply: string }> = {
  ind: { dialog: '#ind-dialog', apply: '#ind-apply' },
  color: { dialog: '#color-dialog', apply: '#color-apply' },
  levels: { dialog: '#levels-dialog', apply: '#levels-apply' },
  // 定型は保存・当てるをその場でするので、適用するものが無い（移るときは閉じるだけ）
  tpl: { dialog: '#tpl-dialog', apply: '' },
  keys: { dialog: '#keys-dialog', apply: '#keys-apply' },
  // その場で保存するので、適用するものが無い
  notify: { dialog: '#notify-dialog', apply: '' },
};
/** 最後に開いた設定のタブ（ツールバーの ⚙ で、そこから開く） */
let lastSettingsTab: SettingsTab = 'ind';

function openSettings(tab: SettingsTab) {
  lastSettingsTab = tab;
  if (tab === 'ind') openIndicatorDialog();
  else if (tab === 'color') openColorDialog(state.tfColors ?? {});
  else if (tab === 'levels') openLevelsDialog();
  else if (tab === 'tpl') void openTemplates();
  else if (tab === 'notify') void openNotifyDialog();
  else openKeysDialog();
}

/** 設定の「通知」: アラートを LINE にも送るか（共通の設定の lineAlert。送るのは開発サーバー。server/line.ts） */
let lineAlert = false;
async function showLineStatus(head = '') {
  const el = $('#line-status');
  el.textContent = `${head} 確かめています…`;
  const u = (await fetch('/api/line', { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => null)) as { configured: boolean; limit?: number | null; used?: number; error?: string } | null;
  el.textContent = `${head} ${
    !u ? '開発サーバーに届きません' : !u.configured ? 'この Mac のキーチェーンに LINE の設定がありません' : u.error ? u.error : u.limit == null ? `今月 ${u.used} 通` : `今月 ${u.used} / ${u.limit} 通（あと ${Math.max(0, u.limit - (u.used ?? 0))} 通）`
  }`;
}
async function openNotifyDialog() {
  $<HTMLInputElement>('#line-on').checked = lineAlert;
  const dlg = $<HTMLDialogElement>('#notify-dialog');
  if (!dlg.open) dlg.showModal();
  await showLineStatus();
}

/** タブを押したとき: 今の画面の変更を適用してから、ほかの画面を開く（適用できなければ移らない） */
function switchSettings(tab: SettingsTab) {
  const now = (Object.keys(SETTINGS_DIALOG) as SettingsTab[]).find((k) => $<HTMLDialogElement>(SETTINGS_DIALOG[k].dialog).open);
  if (now === tab) return;
  if (now) {
    if (SETTINGS_DIALOG[now].apply) {
      $<HTMLButtonElement>(SETTINGS_DIALOG[now].apply).click();
      if ($<HTMLDialogElement>(SETTINGS_DIALOG[now].dialog).open) return;
    } else $<HTMLDialogElement>(SETTINGS_DIALOG[now].dialog).close();
  }
  openSettings(tab);
}

function openLevelsDialog(levels: (k: FiboKind) => readonly number[] = levelsOf) {
  for (const k of ['fibo', 'fiboexp'] as const) {
    // 割合 → %（0.618 → 61.8。小数の誤差を出さない）
    $(`#levels-${k}`).innerHTML = levels(k).map((lv) => levelRow(Math.round(lv * 1e6) / 1e4)).join('');
  }
  $('#levels-error').textContent = '';
  const dlg = $<HTMLDialogElement>('#levels-dialog');
  if (!dlg.open) dlg.showModal();
}

function applyLevelsDialog() {
  const read = (k: FiboKind) =>
    levelsFromPercents([...document.querySelectorAll<HTMLInputElement>(`#levels-${k} input`)].filter((el) => el.value.trim() !== '').map((el) => Number(el.value)));
  const fibo = read('fibo');
  const fiboexp = read('fiboexp');
  if (!fibo.length || !fiboexp.length) {
    $('#levels-error').textContent = 'それぞれ 1 つ以上の水準を入れてください';
    return;
  }
  state.fiboLevels = { fibo, fiboexp };
  for (const p of panes) p.drawings.refresh();
  $<HTMLDialogElement>('#levels-dialog').close();
  save();
}

// ---------------- キーボードのショートカット ----------------
/** 画面で編集中の割り当て */
let keyDraft: Record<string, string[]> = {};
/** キーを待っている枠（働きと何番目か） */
let keyWaiting: { id: string; slot: number } | null = null;

function openKeysDialog(map: Record<string, string[]> = resolveKeymap(keymap)) {
  keyDraft = structuredClone(map);
  keyWaiting = null;
  renderKeysDialog();
  const dlg = $<HTMLDialogElement>('#keys-dialog');
  if (!dlg.open) dlg.showModal();
}

function renderKeysDialog(note = '') {
  let group = '';
  const rows: string[] = [];
  for (const c of KEY_COMMANDS) {
    if (c.group !== group) {
      group = c.group;
      rows.push(`<tr><th colspan="3">${group}</th></tr>`);
    }
    const slot = (n: number) => {
      const k = keyDraft[c.id]?.[n];
      const waiting = keyWaiting?.id === c.id && keyWaiting.slot === n;
      return `<td><button type="button" class="key-slot${waiting ? ' waiting' : ''}" data-id="${c.id}" data-slot="${n}">${waiting ? 'キーを押す…' : k ? keyLabel(k) : '—'}</button></td>`;
    };
    rows.push(`<tr><td>${c.label}</td>${slot(0)}${slot(1)}</tr>`);
  }
  $('#keys-table').innerHTML = rows.join('');
  $('#keys-note').textContent = note;
}

/** キーを待っている枠に k を入れる（null は空にする）。ほかの働きに付いていたら外す */
function assignKey(k: string | null) {
  if (!keyWaiting) return;
  const { id, slot } = keyWaiting;
  keyWaiting = null;
  let note = '';
  const list = [...(keyDraft[id] ?? [])];
  if (k) {
    for (const c of KEY_COMMANDS) {
      if (c.id === id || !keyDraft[c.id]?.includes(k)) continue;
      keyDraft[c.id] = keyDraft[c.id].filter((x) => x !== k);
      note = `${keyLabel(k)} は「${c.label}」から外しました`;
    }
    const other = list.indexOf(k);
    if (other >= 0) list.splice(other, 1);
    list.splice(Math.min(slot, list.length), slot < list.length ? 1 : 0, k);
  } else if (slot < list.length) list.splice(slot, 1);
  keyDraft[id] = list.slice(0, 2);
  renderKeysDialog(note);
}

// ---------------- プロジェクト ----------------
// 検証（口座・時刻）・図形・インジケーター・MT4 履歴をまとめて保存する。切り替えるとページを読み直す。

let leaving = false;

/** 今のプロジェクトを保存し終えてから fn（切り替えなど）を行い、ページを読み直す */
async function reloadInto(fn: () => Promise<unknown>) {
  if (leaving) return;
  setPlaying(false);
  saveState(state);
  await flushSave();
  leaving = true;
  try {
    await fn();
  } catch (e) {
    leaving = false;
    toast(e instanceof Error ? e.message : String(e));
    return;
  }
  location.reload();
}

// ---- 左上のプロジェクトの一覧（フォルダの木） ----
// ボタンに今のプロジェクトの名前を出し、押すとフォルダの木を開く。フォルダは開く・閉じるができ、開いた状態はこの Mac に覚える。
// 一番上の「＋ 新規」「📁＋」と、フォルダの行にマウスを乗せると出るボタン（＋ 中に新規 / 📁＋ 中にフォルダ / ✎ 名前 / 🗑 空なら消す）で作る。
// プロジェクトはドラッグしてフォルダに落とすと移る（一番上の行に落とすとフォルダの外へ）。プロジェクトの行に落とすと並べ替える（index.json の order）。

const OPEN_FOLDERS_KEY = 'fx-practice-open-folders';
/** お気に入り（★）のプロジェクトの ID（全部の Mac で共通。共通の設定の favorites） */
let favorites: string[] = [];

function toggleFavorite(id: string) {
  favorites = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
  void saveAppSettings({ favorites });
  renderProjectPanel();
}

interface FolderNode {
  name: string;
  path: string;
  folders: Map<string, FolderNode>;
  projects: ProjectMeta[];
}

function projectTree(): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: new Map(), projects: [] };
  const nodeAt = (folder: string) => {
    let node = root;
    for (const part of folder.split('/').filter(Boolean)) {
      const path = node.path ? `${node.path}/${part}` : part;
      if (!node.folders.has(part)) node.folders.set(part, { name: part, path, folders: new Map(), projects: [] });
      node = node.folders.get(part)!;
    }
    return node;
  };
  // 空のフォルダも出す
  for (const f of listFolders()) nodeAt(f);
  for (const p of listProjects()) nodeAt(p.folder ?? '').projects.push(p);
  return root;
}

function openFolders(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_FOLDERS_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function saveOpenFolders(open: Set<string>) {
  try {
    localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...open]));
  } catch {
    // 覚えられなくても開閉はできる
  }
}

/** folder とその親を開いた状態にする */
function openFolder(folder: string) {
  const open = openFolders();
  const parts = folder.split('/').filter(Boolean);
  parts.forEach((_, i) => open.add(parts.slice(0, i + 1).join('/')));
  saveOpenFolders(open);
}

function renderProjectPanel() {
  const open = openFolders();
  const cur = currentMeta();
  // 今のプロジェクトが入っているフォルダはいつも開いておく
  const parts = (cur.folder ?? '').split('/').filter(Boolean);
  parts.forEach((_, i) => open.add(parts.slice(0, i + 1).join('/')));
  const count = (n: FolderNode): number => n.projects.length + [...n.folders.values()].reduce((s, f) => s + count(f), 0);
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const html = (n: FolderNode): string => {
    const folders = [...n.folders.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    return `<ul>${folders
      .map((f) => {
        const isOpen = open.has(f.path);
        const c = count(f);
        const p = esc(f.path);
        return `<li class="pj-folder"><div class="pj-row pj-drop" data-folder="${p}" draggable="false">
          <span class="pj-name">${isOpen ? '▾' : '▸'} 📁 ${esc(f.name)}</span><span class="pj-count">${c}</span>
          <span class="pj-acts"><button type="button" data-act="new" data-folder="${p}" title="この中に新しいプロジェクト">＋</button><button type="button" data-act="mkdir" data-folder="${p}" title="この中にフォルダを作る">📁＋</button><button type="button" data-act="rename" data-folder="${p}" title="フォルダの名前を変える">✎</button>${c ? '' : `<button type="button" data-act="rmdir" data-folder="${p}" title="この空のフォルダを消す">🗑</button>`}</span>
        </div>${isOpen ? html(f) : ''}</li>`;
      })
      .join('')}${n.projects
      .map((p) => `<li><div class="pj-row${p.id === cur.id ? ' pj-current' : ''}" data-project="${p.id}" draggable="true" title="クリックで開く。ドラッグして並べ替え・フォルダに落とすと移る">${p.id === cur.id ? '✓ ' : '　'}<span class="pj-name">${esc(p.name)}</span>${star(p.id)}</div></li>`)
      .join('')}</ul>`;
  };
  // ★ はいつも出し、☆ はマウスを乗せたときだけ出す
  const star = (id: string) => {
    const on = favorites.includes(id);
    return `<button type="button" class="pj-star${on ? ' pj-star-on' : ''}" data-star="${id}" title="${on ? 'お気に入りから外す' : 'お気に入りにする（右に並べる）'}">${on ? '★' : '☆'}</button>`;
  };
  // お気に入りは右の列に、付けた順（ドラッグで並べ替えた順）で並べる（消したプロジェクトは出さない）
  const byId = new Map(listProjects().map((p) => [p.id, p]));
  const favs = favorites.map((id) => byId.get(id)).filter((p): p is ProjectMeta => !!p);
  const favCol = favs.length
    ? `<div class="pj-fav"><div class="pj-head"><span>★ お気に入り</span></div><ul>${favs
        .map((p) => `<li><div class="pj-row${p.id === cur.id ? ' pj-current' : ''}" data-project="${p.id}" data-fav="${p.id}" draggable="true" title="${esc(p.folder ? `${p.folder.split('/').join(' ／ ')} ／ ${p.name}` : p.name)}（クリックで開く。ドラッグで並べ替え）">${p.id === cur.id ? '✓ ' : '　'}<span class="pj-name">${esc(p.name)}</span>${star(p.id)}</div></li>`)
        .join('')}</ul></div>`
    : '';
  $('#project-panel').innerHTML = `<div class="pj-cols"><div class="pj-main"><div class="pj-head pj-drop" data-folder="" title="ここにプロジェクトを落とすと、フォルダの外に出す">
      <span>プロジェクト</span>
      <span class="pj-head-acts"><button type="button" data-act="new" data-folder="" title="新しいプロジェクト（フォルダの外）">＋ 新規</button><button type="button" data-act="mkdir" data-folder="" title="フォルダを作る">📁＋</button></span>
    </div>${html(projectTree())}</div>${favCol}</div>`;
}

function renderProjectButton() {
  const cur = currentMeta();
  const btn = $('#project');
  btn.textContent = cur.name;
  // メモの最初の数行もマウスを乗せると出す
  const note = (state?.note ?? '').trim().split('\n').slice(0, 4).join('\n');
  btn.title = `${cur.folder ? `${cur.folder.split('/').join(' ／ ')} ／ ` : ''}${cur.name}（クリックでプロジェクトの一覧）${note ? `\n\n${note}` : ''}`;
}

function setProjectPanel(show: boolean) {
  const panel = $('#project-panel');
  if (show) {
    renderProjectPanel();
    const r = $('#project').getBoundingClientRect();
    panel.style.left = `${Math.max(4, r.left)}px`;
    panel.style.top = `${r.bottom + 4}px`;
  }
  panel.hidden = !show;
  $('#project').setAttribute('aria-expanded', String(show));
}

/** 定型の一覧（起動したときと、定型の画面を開いたときに読む） */
let templatesCache: { templates: ChartTemplate[]; default: string | null } = { templates: [], default: null };
const defaultTemplate = () => templatesCache.templates.find((t) => t.name === templatesCache.default) ?? null;

/**
 * 新しいプロジェクトの中身。「★」の定型があればそれを使い、無ければ今のプロジェクトの
 * 銘柄・並べ方・時間足・インジケーター・図形の色・右の余白などを引き継ぐ
 */
function newProjectState(): AppState {
  const t = defaultTemplate();
  if (t) return applyTemplate({ ...defaultState(), symbol: state.symbol }, t.settings);
  return {
    ...defaultState(),
    symbol: state.symbol,
    zone: state.zone,
    layout: state.layout,
    panes: structuredClone(state.panes),
    indicatorSets: structuredClone(state.indicatorSets),
    tfColors: structuredClone(state.tfColors),
    lineWidths: structuredClone(state.lineWidths),
    fiboLevels: structuredClone(state.fiboLevels),
    hiddenTfs: structuredClone(state.hiddenTfs),
    hideOneClick: state.hideOneClick,
    rightOffset: state.rightOffset,
  };
}

function newProjectIn(folder: string | undefined) {
  const where = folder ? `「${folder.split('/').join(' ／ ')}」の中に` : '';
  const t = defaultTemplate();
  const name = prompt(`${where}新しいプロジェクトの名前（${t ? `定型「${t.name}」で作ります` : '今のプロジェクトの設定を引き継ぎます'}）`, `プロジェクト ${listProjects().length + 1}`);
  if (!name) return;
  reloadInto(() => createProject(name, newProjectState(), folder || undefined));
}

async function folderAction(act: string, folder: string) {
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e));
  if (act === 'new') return newProjectIn(folder);
  if (act === 'mkdir') {
    const name = prompt(folder ? `「${folder.split('/').join(' ／ ')}」の中に作るフォルダの名前` : '作るフォルダの名前');
    if (!name?.trim()) return;
    if (name.includes('/')) return toast('フォルダの名前に / は使えません（中にフォルダを作るときは、そのフォルダの 📁＋ を押してください）');
    try {
      const f = await createFolder(folder ? `${folder}/${name}` : name);
      openFolder(f);
      renderProjectPanel();
    } catch (e) {
      fail(e);
    }
    return;
  }
  if (act === 'rename') {
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
    const name = prompt('フォルダの新しい名前', folder.slice(parent ? parent.length + 1 : 0));
    if (!name?.trim()) return;
    if (name.includes('/')) return toast('フォルダの名前に / は使えません');
    try {
      const to = await renameFolder(folder, parent ? `${parent}/${name}` : name);
      // 開いていたフォルダは、名前を変えた後も開いたままにする
      const open = openFolders();
      saveOpenFolders(new Set([...open].map((x) => (x === folder ? to : x.startsWith(`${folder}/`) ? to + x.slice(folder.length) : x))));
      openFolder(to);
      renderProjectPanel();
      renderProjectButton();
    } catch (e) {
      fail(e);
    }
    return;
  }
  if (act === 'rmdir') {
    if (!confirm(`空のフォルダ「${folder.split('/').join(' ／ ')}」を消しますか？`)) return;
    try {
      await deleteFolder(folder);
      renderProjectPanel();
    } catch (e) {
      fail(e);
    }
  }
}

// ---- 定型の画面 ----
function renderTemplates() {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const rows = templatesCache.templates.map((t) => {
    const isDefault = t.name === templatesCache.default;
    const n = esc(t.name);
    return `<tr><td class="${isDefault ? 'tpl-default' : ''}">${isDefault ? '★ ' : ''}${n}</td><td>
      <button type="button" data-tpl="apply" data-name="${n}" title="このプロジェクトの並べ方・インジケーター・色などを、この定型にする">当てる</button>
      <button type="button" data-tpl="default" data-name="${n}" title="新しいプロジェクトを作るときにこの定型を使う">${isDefault ? '★ 解除' : '★ 新規に使う'}</button>
      <button type="button" data-tpl="overwrite" data-name="${n}" title="今のチャートの設定で、この定型を上書きする">上書き</button>
      <button type="button" data-tpl="delete" data-name="${n}">削除</button></td></tr>`;
  });
  $('#tpl-table').innerHTML = rows.length
    ? rows.join('')
    : '<tr><td colspan="2" class="hint">まだ定型がありません。下で名前を付けて、今のチャートを保存してください</td></tr>';
}

async function openTemplates() {
  templatesCache = await loadTemplates();
  renderTemplates();
  $('#tpl-error').textContent = '';
  $<HTMLInputElement>('#tpl-name').value = '';
  const dlg = $<HTMLDialogElement>('#tpl-dialog');
  if (!dlg.open) dlg.showModal();
}

function setupTemplates() {
  void loadTemplates().then((v) => (templatesCache = v));
  const fail = (e: unknown) => ($('#tpl-error').textContent = e instanceof Error ? e.message : String(e));
  $('#tpl-save').addEventListener('click', async () => {
    const name = $<HTMLInputElement>('#tpl-name').value.trim();
    if (!name) return void ($('#tpl-error').textContent = '定型の名前を入れてください');
    if (templatesCache.templates.some((t) => t.name === name) && !confirm(`「${name}」はもうあります。上書きしますか？`)) return;
    try {
      await saveTemplate(name, pickTemplate(state));
      templatesCache = await loadTemplates();
      renderTemplates();
      $<HTMLInputElement>('#tpl-name').value = '';
      toast(`定型「${name}」を保存しました`);
    } catch (e) {
      fail(e);
    }
  });
  $('#tpl-table').addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-tpl]');
    if (!b) return;
    const name = b.dataset.name!;
    const t = templatesCache.templates.find((x) => x.name === name);
    if (!t) return;
    try {
      if (b.dataset.tpl === 'apply') {
        if (!confirm(`定型「${name}」をこのプロジェクトに当てますか？（並べ方・時間足・インジケーター・色などが置き換わります。検証と図形はそのまま）`)) return;
        state = applyTemplate(state, t.settings);
        $<HTMLDialogElement>('#tpl-dialog').close();
        // 並べ方やインジケーターを作り直すので、保存して読み直す
        await reloadInto(async () => {});
        return;
      }
      if (b.dataset.tpl === 'default') await setDefaultTemplate(templatesCache.default === name ? null : name);
      if (b.dataset.tpl === 'overwrite') {
        if (!confirm(`定型「${name}」を今のチャートの設定で上書きしますか？`)) return;
        await saveTemplate(name, pickTemplate(state));
      }
      if (b.dataset.tpl === 'delete') {
        if (!confirm(`定型「${name}」を削除しますか？`)) return;
        await deleteTemplate(name);
      }
      templatesCache = await loadTemplates();
      renderTemplates();
    } catch (err) {
      fail(err);
    }
  });
}

function setupProjects() {
  setupTemplates();
  const cur = currentMeta();
  renderProjectButton();
  const panel = $('#project-panel');
  $('#project').addEventListener('click', () => setProjectPanel(!!panel.hidden));
  panel.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    // ★・☆ でお気に入りを付け外しする（開かない）
    const star = t.closest<HTMLButtonElement>('button[data-star]');
    if (star) {
      e.stopPropagation();
      toggleFavorite(star.dataset.star!);
      return;
    }
    // フォルダの行のボタン・一番上のボタン
    const act = t.closest<HTMLButtonElement>('button[data-act]');
    if (act) {
      e.stopPropagation();
      void folderAction(act.dataset.act!, act.dataset.folder ?? '');
      return;
    }
    const b = t.closest<HTMLElement>('.pj-row');
    if (!b) return;
    if (b.dataset.folder !== undefined) {
      // フォルダを開く・閉じる
      const open = openFolders();
      const f = b.dataset.folder;
      if (open.has(f)) for (const x of [...open]) x === f || x.startsWith(`${f}/`) ? open.delete(x) : 0;
      else open.add(f);
      saveOpenFolders(open);
      renderProjectPanel();
      return;
    }
    const id = b.dataset.project!;
    setProjectPanel(false);
    if (id !== currentMeta().id) reloadInto(() => switchProject(id));
  });
  // お気に入りの列は、ドラッグで並べ替える（行の上半分なら前、下半分なら後ろへ）
  const favAt = (e: DragEvent) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-fav]');
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { row, after: e.clientY > r.top + r.height / 2 };
  };
  const clearFavDrop = () => panel.querySelectorAll('.pj-drop-before, .pj-drop-after').forEach((x) => x.classList.remove('pj-drop-before', 'pj-drop-after'));
  panel.addEventListener('dragstart', (e) => {
    const fav = (e.target as HTMLElement).closest<HTMLElement>('[data-fav]');
    if (!fav || !e.dataTransfer) return;
    e.dataTransfer.setData('text/x-fxp-fav', fav.dataset.fav!);
    e.dataTransfer.effectAllowed = 'move';
  });
  panel.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('text/x-fxp-fav')) return;
    const at = favAt(e);
    clearFavDrop();
    if (!at) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    at.row.classList.add(at.after ? 'pj-drop-after' : 'pj-drop-before');
  });
  panel.addEventListener('dragend', clearFavDrop);
  panel.addEventListener('drop', (e) => {
    const id = e.dataTransfer?.getData('text/x-fxp-fav');
    const at = favAt(e);
    clearFavDrop();
    if (!id || !at) return;
    e.preventDefault();
    const to = at.row.dataset.fav!;
    if (to === id) return;
    const rest = favorites.filter((x) => x !== id);
    rest.splice(rest.indexOf(to) + (at.after ? 1 : 0), 0, id);
    favorites = rest;
    void saveAppSettings({ favorites });
    renderProjectPanel();
  });
  // ドラッグしてフォルダに落とすと移す
  panel.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-project]');
    if (!row || !e.dataTransfer || row.dataset.fav) return;
    e.dataTransfer.setData('text/x-fxp-project', row.dataset.project!);
    e.dataTransfer.effectAllowed = 'move';
  });
  const dropTarget = (e: DragEvent) => (e.target as HTMLElement).closest<HTMLElement>('.pj-drop');
  // 木の中のプロジェクトの行に落とすと、その前（上半分）か後ろ（下半分）へ並べ替える（別のフォルダの行ならそのフォルダへ移す）
  const projAt = (e: DragEvent) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.pj-main [data-project]');
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { row, after: e.clientY > r.top + r.height / 2 };
  };
  const clearProjDrop = () => panel.querySelectorAll('.pj-over, .pj-drop-before, .pj-drop-after').forEach((x) => x.classList.remove('pj-over', 'pj-drop-before', 'pj-drop-after'));
  panel.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('text/x-fxp-project')) return;
    const at = projAt(e);
    const target = at ? null : dropTarget(e);
    clearProjDrop();
    if (!at && !target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (at) at.row.classList.add(at.after ? 'pj-drop-after' : 'pj-drop-before');
    else target!.classList.add('pj-over');
  });
  panel.addEventListener('dragleave', (e) => dropTarget(e)?.classList.remove('pj-over'));
  panel.addEventListener('dragend', clearProjDrop);
  panel.addEventListener('drop', (e) => {
    const at = projAt(e);
    const target = at ? null : dropTarget(e);
    const id = e.dataTransfer?.getData('text/x-fxp-project');
    clearProjDrop();
    if ((!at && !target) || !id) return;
    e.preventDefault();
    const p = listProjects().find((x) => x.id === id);
    if (!p) return;
    let folder = target?.dataset.folder ?? '';
    if (at) {
      const to = at.row.dataset.project!;
      if (to === id) return;
      folder = listProjects().find((x) => x.id === to)?.folder ?? '';
      void moveProjectBefore(id, to, at.after).catch((err) => toast(err instanceof Error ? err.message : String(err)));
      renderProjectPanel();
    }
    if ((p.folder ?? '') === folder) return;
    setProjectFolder(id, folder).then(
      () => {
        if (folder) openFolder(folder);
        renderProjectPanel();
        renderProjectButton();
      },
      (err) => toast(err instanceof Error ? err.message : String(err)),
    );
  });
  document.addEventListener('mousedown', (e) => {
    const t = e.target as Node;
    if (!panel.hidden && !panel.contains(t) && !$('#project').contains(t)) setProjectPanel(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) setProjectPanel(false);
  });
  $('#project-menu').addEventListener('click', (ev) => {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, [
      // 今のプロジェクトと同じフォルダに作る
      ['新しいプロジェクト…', () => newProjectIn(currentMeta().folder)],
      [
        '名前を変更…',
        () => {
          const name = prompt('プロジェクトの名前', currentMeta().name);
          if (!name) return;
          renameProject(cur.id, name).then(renderProjectButton, (e) => toast(e instanceof Error ? e.message : String(e)));
        },
      ],
      [
        'フォルダに入れる…',
        () => {
          const used = [...new Set(listProjects().map((x) => x.folder).filter(Boolean))];
          const folder = prompt(
            `入れるフォルダの名前（空にするとフォルダから出します。「実トレード/2026」のように / で区切ると 2 段になります）${used.length ? `\n今あるフォルダ: ${used.join('、')}` : ''}`,
            currentMeta().folder ?? '',
          );
          if (folder === null) return;
          setProjectFolder(cur.id, folder).then(
            () => {
              renderProjectButton();
              toast(currentMeta().folder ? `「${currentMeta().folder}」に入れました` : 'フォルダから出しました');
            },
            (e) => toast(e instanceof Error ? e.message : String(e)),
          );
        },
      ],
      ['複製', () => reloadInto(() => createProject(`${currentMeta().name} のコピー`, { ...structuredClone(state), alwaysLive: undefined }, currentMeta().folder))],
      [
        'ファイルに書き出す',
        () => {
          const blob = new Blob([exportProject(currentMeta().name, state)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `${currentMeta().name}.fxp.json`;
          a.click();
          URL.revokeObjectURL(a.href);
        },
      ],
      ['ファイルから読み込む…', () => $('#project-file').click()],
      [
        'このプロジェクトを削除',
        () => {
          if (listProjects().length <= 1) return toast('最後のプロジェクトは削除できません');
          if (!confirm(`「${currentMeta().name}」を削除しますか？元に戻せません`)) return;
          // 消すプロジェクトは保存しない
          leaving = true;
          deleteProject(cur.id).then(
            () => location.reload(),
            (e) => {
              leaving = false;
              toast(e instanceof Error ? e.message : String(e));
            },
          );
        },
      ],
      ['保存先を表示', () => toast(storeInfo().remote ? `保存先: ${storeInfo().dir}` : '保存先のフォルダに届かないため、ブラウザの中だけに保存しています')],
    ]);
  });
  $<HTMLInputElement>('#project-file').addEventListener('change', async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    await reloadInto(() => importProject(text));
  });
}

// ---------------- 操作 ----------------
async function changeSymbol(symbol: string) {
  if (account.positions.length || account.orders.length) {
    toast('ポジションと待機注文をすべて閉じてから銘柄を切り替えてください');
    symbolEl.value = md.symbol;
    symbolMenu.refresh();
    return;
  }
  // 仮想の取引で操作の記録があれば、切り替えると今の時刻が新しい出発点になり、それより前に戻れなくなるので確かめる
  // （2026-11-26 に、再生がデータの終わりまで進んだ後に銘柄を切り替えて、検証の続きに戻れなくなった）
  if (!mt4Mode() && test().actions.length > 0) {
    const at = formatTimeWithWeekday(state.cursor, state.zone, rule);
    if (
      !confirm(
        `銘柄を ${md.symbol.toUpperCase()} から ${symbol.toUpperCase()} に切り替えると、今の時刻（${at}）がこの検証の新しい出発点になり、それより前には戻れなくなります（取引の記録と残高は残ります）。\n\n切り替えますか？`,
      )
    ) {
      symbolEl.value = md.symbol;
      symbolMenu.refresh();
      return;
    }
  }
  setPlaying(false);
  clearTradeHighlight();
  // 今の口座を出発点にして、新しい銘柄で続ける
  test().baseline = { time: state.cursor, balance: account.balance, history: account.history.slice(), nextTicket: account.nextTicket };
  test().actions = [];
  test().ledger = undefined;
  state.symbol = symbol;
  // 固定スプレッドの検証なら、切り替え先の銘柄のスプレッドも決めておく（無ければ初期値）
  const sp = test().spreadPips;
  if (sp && sp[symbol] === undefined) sp[symbol] = DEFAULT_SPREAD_PIPS[symbol] ?? 0.5;
  await openSymbol(symbol, state.cursor);
  test().baseline.time = md.bid[cursor].t;
  freshRunner();
  renderChart(true);
  scrollToNow();
  // EasyOrder を開いたままなら、S/L・T/P を新しい銘柄の価格の近くに置き直す（前の銘柄の価格のままだと桁が違う）
  if (eo().open) eoSetDefaults();
  refresh();
  // ライブのまま銘柄を替えたら、その銘柄の最新まで進む
  if (live) void followLatest(true);
}

/** 操作の対象のチャート（時間足・インジケーター・拡大縮小・←→ はこのチャートに効く） */
function setActivePane(p: ChartPane) {
  if (active === p) return;
  active = p;
  state.activePane = p.index;
  for (const x of panes) x.setActive(x === p && visiblePanes().length > 1);
  syncTfButtons();
  save();
}

function syncTfButtons() {
  document.querySelectorAll<HTMLButtonElement>('[data-tf]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tf === active.tf)));
}

/** 時間足を変えたときに保った右端の時刻（長い時間足を通っても、元の細かい時刻に戻れるように） */
const tfAnchor = new WeakMap<ChartPane, number>();

function setTf(tf: Timeframe) {
  // 見ていた場所（右端の時刻）を保つ。最新の足を見ていたら、新しい時間足でも最新へ。
  // 週足・月足の右端は足の終わりの時刻しか分からないので、前に保った時刻がその足の中なら、そちらを使う
  // （月足で今月を見ていても「最新」ではなく、その中の前に保った時刻に戻る）
  let anchor = active.currentAnchor();
  const hint = tfAnchor.get(active);
  const base = active.anchorTime();
  if (hint !== undefined && base !== null && hint <= base && hint > base - (active.tf === 'MN' ? 31 * 1440 : TIMEFRAMES[active.tf]) * 60_000) anchor = hint;
  if (anchor === null) tfAnchor.delete(active);
  else tfAnchor.set(active, anchor);
  active.tf = tf;
  paneState(active).tf = tf;
  // インジケーターは時間足ごと。その時間足の設定に切り替える
  active.indicators.setConfig(indicatorsFor(tf));
  syncTfButtons();
  active.renderAt(anchor);
  // 行のダブルクリックや矢印で取引を見ているときは、時間足を変えてもその取引（エントリー〜決済）が収まるようにする（行のダブルクリックと同じく右寄り）
  if (highlightRange) active.fitTimeRange(highlightRange.from, highlightRange.to, true);
  renderQuotes();
  save();
  void ensureIndicatorHistory();
}

function setLayout(layout: Layout) {
  state.layout = layout;
  chartsEl.className = `layout-${layout}`;
  const n = LAYOUT_PANES[layout];
  panes.forEach((p, i) => (p.el.hidden = i >= n));
  if (active.el.hidden) setActivePane(panes[0]);
  for (const x of panes) x.setActive(x === active && n > 1);
  $<HTMLSelectElement>('#layout').value = layout;
  renderChart(true);
  scrollToNow();
  renderQuotes();
  save();
  void ensureIndicatorHistory();
}

/** チャートを 4 枚作る（表示するのは並べ方の枚数だけ） */
function createPanes() {
  const host: PaneHost = {
    rciZone: () => rciZoneCfg,
    agg: getAgg,
    dataVersion: () => dataVersion,
    cursor: () => (peek ? peek.bid.length - 1 : cursor),
    bid: () => peek?.bid ?? md.bid,
    forming: () => (!peek && live && liveBar && liveBarSym === md.symbol && liveBar.t > (md.bid[md.bid.length - 1]?.t ?? Infinity) ? liveBar : null),
    rule: () => rule,
    toChart,
    symbol: () => md.symbol,
    digits: () => md.digits,
    activate: setActivePane,
    nearLeftEdge: (p) => (peek ? void peekEarlier() : loadEarlier(p)),
    lead: (p) => (leader = p),
    unlead: (p) => {
      if (leader === p) leader = null;
    },
    toggleCrosshair: () => setCrosshair(!crosshairOn),
    crosshairMoved: (p, at) => {
      for (const x of visiblePanes()) if (x !== p) x.mirrorCrosshair(at);
    },
    crosshairOn: () => crosshairOn,
    pip: () => spec.pip,
    palette: () => palette,
    setPalette: (colors) => {
      palette = colors;
      void saveAppSettings({ palette: colors });
    },
    countdownStyle: () => countdownStyle,
    setCountdownStyle: (st) => {
      countdownStyle = st ?? DEFAULT_COUNTDOWN;
      for (const p of panes) p.applyCountdownStyle();
      void saveAppSettings({ countdown: countdownStyle });
    },
    styleBarPos: () => styleBarPos,
    setStyleBarPos: (pos) => {
      styleBarPos = pos;
      void saveAppSettings({ styleBarPos: pos });
    },
    rangeChanged: (p) => {
      // チャートはいつも連動する。マウスで動かしているチャートにだけ、ほかを合わせる（合わせた側の動きでは何もしない）
      if (p !== leader || p.el.hidden) return;
      // 最新の足の右に空き（右の余白）が見えているときは、ほかのチャートにも同じ本数の空きを置く。
      // 右端の時刻でそろえると、短い時間足の余白（M1 の 12 本 = 12 分）は長い時間足では 1 本にも満たないので、
      // M15 などの最新の足が画面の右端にくっついて余白が無くなった（2026-11-23）
      const pos = p.scrollPos();
      if (pos > 0) {
        for (const x of visiblePanes()) if (x !== p) x.setScrollPos(pos);
        return;
      }
      const t = p.anchorTime();
      if (t === null) return;
      for (const x of visiblePanes()) if (x !== p) x.alignTo(t);
    },
    setRightOffset: (bars) => {
      state.rightOffset = bars;
      for (const p of panes) p.setRightOffset(bars);
      save();
    },
  };
  panes = state.panes!.map((ps, i) => {
    const el = document.createElement('div');
    el.className = 'pane';
    chartsEl.append(el);
    const p = new ChartPane(i, el, host, ps.tf, indicatorsFor(ps.tf));
    p.overlay.onEdit = onLineEdit;
    p.overlay.onArrowClick = (ref) => !p.drawings.tool && void openArrowTrade(ref);
    p.overlay.onArrowContext = (ref, e) => ref.kind !== 'position' && openTagPickerFor(ref.kind, ref.ticket, ref.kind === 'history' ? ref.close : undefined, e.clientX, e.clientY);
    p.drawings.colorOf = (d) => d.custom ?? (d.tf ? (state.tfColors?.[d.tf] ?? DEFAULT_TF_COLORS[d.tf] ?? d.color) : d.color);
    p.drawings.levelsOf = levelsOf;
    p.drawings.widthOf = (k) => state.lineWidths?.[k] ?? defaultLineWidth(k);
    p.drawings.timeLabel = (t) => formatTimeWithWeekday(t, state.zone, rule);
    p.drawings.onNotice = (msg) => toast(msg);
    p.drawings.onEditLevels = () => openSettings('levels');
    // 何も無い所の右クリック: その価格にアラート・水平線を置く（MT4 の「アラート」と同じ。2026-11-26）
    p.drawings.onEmptyContext = (e, pt) => {
      const lv = formatPrice(pt.p, md.digits);
      showMenu(e.clientX, e.clientY, [
        [`🔔 アラート ${lv}`, () => p.drawings.addHline(pt, true)],
        [`― 水平線 ${lv}`, () => p.drawings.addHline(pt, false)],
        ['☑ トレード済みの印', () => p.drawings.addStamp(pt)],
        [`${state.hideTradeLines ? '　' : '✓'} エントリー・S/L・T/P の線`, toggleTradeLines],
      ]);
    };
    p.overlay.showLines = !state.hideTradeLines;
    setupRciPane(p);
    p.setRightOffset(state.rightOffset ?? 12);
    return p;
  });
  active = panes[Math.min(state.activePane ?? 0, panes.length - 1)];
  // 開発中の調査用（本番のビルドには入らない）
  if (import.meta.env.DEV) Object.assign(window, { __fx: { panes, active: () => active } });
}

/** 保有中・待機中の注文の線を隠す・出す（全部のチャート。プロジェクトごとに覚える） */
function toggleTradeLines() {
  state.hideTradeLines = !state.hideTradeLines;
  for (const p of panes) p.overlay.showLines = !state.hideTradeLines;
  renderQuotes();
  save();
}

/** 隠していない時間足（ツールバーと「1 つ長い・短い時間足」のキーで使う） */
function shownTfs(): Timeframe[] {
  return (Object.keys(TIMEFRAMES) as Timeframe[]).filter((tf) => !state.hiddenTfs?.includes(tf));
}

function showTfButtons() {
  document.querySelectorAll<HTMLButtonElement>('#timeframes [data-tf]').forEach((b) => (b.hidden = !!state.hiddenTfs?.includes(b.dataset.tf!)));
}

function setupControls() {
  const tfBar = $('#timeframes');
  for (const name of Object.keys(TIMEFRAMES) as Timeframe[]) {
    const btn = document.createElement('button');
    btn.textContent = name;
    btn.dataset.tf = name;
    btn.addEventListener('click', () => setTf(name));
    tfBar.append(btn);
  }
  // 右クリックで、ツールバーに出す時間足を選ぶ（使わない時間足を隠す）
  tfBar.title = '右クリックで、表示する時間足を選べます';
  showTfButtons();
  const tfMenu = (x: number, y: number) =>
    showMenu(
      x,
      y,
      (Object.keys(TIMEFRAMES) as Timeframe[]).map((tf) => [
        `${state.hiddenTfs?.includes(tf) ? '　' : '✓'} ${tf}`,
        () => {
          const hidden = new Set(state.hiddenTfs ?? []);
          if (hidden.has(tf)) hidden.delete(tf);
          else if (hidden.size < Object.keys(TIMEFRAMES).length - 1) hidden.add(tf);
          state.hiddenTfs = [...hidden];
          showTfButtons();
          save();
          tfMenu(x, y); // 続けて選べるように開いたままにする
        },
      ]),
    );
  tfBar.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    tfMenu(e.clientX, e.clientY);
  });

  // 図形はすべてのチャートで共通（どのチャートに描いても全部に出る）
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) =>
    b.addEventListener('click', () => {
      const tool = (b.dataset.tool || null) as DrawingKind | null;
      for (const p of panes) p.drawings.setTool(tool);
    }),
  );
  const showTool = (tool: DrawingKind | null) =>
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.tool || null) === tool)));
  for (const p of panes) {
    p.drawings.onToolChange = (tool) => {
      // 1 枚で描き終えたら、ほかのチャートのツールも戻す
      if (tool === null) for (const x of panes) if (x.drawings.tool !== null) x.drawings.setTool(null);
      showTool(tool);
    };
    p.drawings.onDeleteLines = (n) => toast(`つながった線を ${n} 本消しました（⌘Z で元に戻す）`);
    p.drawings.onChange = () => {
      const all = p.drawings.drawings;
      // 価格のアラートの線はプロジェクトに入れず、全部のプロジェクトで共通のアラートとして開発サーバーへ送る
      state.drawings[md.symbol] = all.filter((d) => !isAlertLine(d));
      for (const x of panes) {
        if (x === p) continue;
        x.drawings.drawings = all;
        x.drawings.refresh();
      }
      syncAlertsFrom(all);
      recordDrawingChange();
      save();
    };
  }
  showTool(null);
  $('#magnet-btn').addEventListener('click', () => setMagnet(!magnetOn));
  updateRciMonitor = setupRciMonitor(
    $('#chart-area'),
    $('#rci-monitor-btn'),
    () => rciMonitorCfg,
    (c) => {
      rciMonitorCfg = c;
      void saveAppSettings({ rciMonitor: c });
    },
    rciDirections,
  );
  setupQuickNotes(
    $('#quick-notes-btn'),
    () => notebook,
    (book) => {
      notebook = book;
      void saveAppSettings({ notebook: book });
    },
  );
  $('#toast').addEventListener('click', () => {
    const act = toastAction;
    if (!act) return;
    $('#toast').classList.remove('show', 'clickable');
    toastAction = null;
    act();
  });
  // 📷: クリックで撮る、ダブルクリックで撮る時間足の設定、右クリックで保存先のフォルダを開く。
  // ダブルクリックの 1 回目で撮り始めないよう、クリックは少し待ってから撮る
  let shotClick: ReturnType<typeof setTimeout> | undefined;
  $('#shots-btn').addEventListener('click', (e) => {
    clearTimeout(shotClick);
    if (e.detail >= 2) return openShotMenu();
    shotClick = setTimeout(() => void takeShots(), 250);
  });
  $('#shots-btn').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openShotFolder();
  });
  $('#clear-drawings').addEventListener('click', () => {
    if (active.drawings.drawings.length && confirm(`${md.symbol.toUpperCase()} の図形をすべて消しますか？（ロックした図形は残します）`)) active.drawings.clearAll();
  });

  $('#zoom-in').addEventListener('click', () => active.zoom(1.25));
  $('#zoom-out').addEventListener('click', () => active.zoom(0.8));
  $('#toggle-history').addEventListener('click', (e) => {
    const on = !panes[0].overlay.showHistory;
    for (const p of panes) p.overlay.showHistory = on;
    (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(on));
    renderQuotes();
  });
  // ワンクリック注文（SELL・BUY とロット）を出す・隠す。隠してもロットの値は新規注文などで使う
  const showOneClick = () => {
    $('#oneclick').hidden = !!state.hideOneClick;
    $('#toggle-oneclick').setAttribute('aria-pressed', String(!state.hideOneClick));
  };
  showOneClick();
  $('#toggle-oneclick').addEventListener('click', () => {
    state.hideOneClick = !state.hideOneClick;
    showOneClick();
    save();
  });
  $<HTMLSelectElement>('#layout').addEventListener('change', (e) => setLayout((e.target as HTMLSelectElement).value as Layout));
  // 最新の足（今の時刻）が右端に来るように全部のチャートを動かす。拡大率はそのまま（MT4 の End キーと同じ）
  $('#to-now').addEventListener('click', () => scrollToNow());
  $('#zoom-reset').addEventListener('click', () => {
    for (const p of visiblePanes()) p.resetZoom();
  });

  const zoneEl = $<HTMLSelectElement>('#zone');
  zoneEl.addEventListener('change', () => {
    state.zone = zoneEl.value as DisplayZone;
    dataChanged();
    renderChart(true, false);
    scrollToNow();
    refresh();
  });

  $('#new-order').addEventListener('click', () => openOrderDialog());
  $('#new-test').addEventListener('click', openNewTestDialog);

  $('#sell-btn').addEventListener('click', () => act({ kind: 'market', side: 'sell', lots: state.lots, sl: null, tp: null }));
  $('#buy-btn').addEventListener('click', () => act({ kind: 'market', side: 'buy', lots: state.lots, sl: null, tp: null }));
  lotsEl.addEventListener('change', () => {
    const v = Math.round(Number(lotsEl.value) * 100) / 100;
    if (v > 0) state.lots = v;
    lotsEl.value = String(state.lots);
    save();
  });

  playBtn.addEventListener('click', togglePlay);
  $('#peek-exit').addEventListener('click', () => clearTradeHighlight());
  // 画面（設定・注文・新しい検証など）は、外の暗い所をクリックすると閉じる（キャンセルと同じ。Esc と同じく、変えた所は適用しない。2026-11-21）。
  // 押した所と離した所の両方が外のときだけ（入力欄の文字を選んでいて外で離したときは閉じない）
  let backdropDown: HTMLDialogElement | null = null;
  const outside = (d: HTMLDialogElement, e: MouseEvent) => {
    if (e.target !== d) return false;
    const r = d.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  document.addEventListener('mousedown', (e) => {
    const d = e.target instanceof HTMLDialogElement && e.target.open ? e.target : null;
    backdropDown = d && outside(d, e) ? d : null;
  });
  document.addEventListener('click', (e) => {
    const d = backdropDown;
    backdropDown = null;
    if (!d || !d.open || !outside(d, e)) return;
    // Esc と同じ「cancel」を出す（キーを待っている間など、止めている画面は閉じない）
    if (d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close('cancel');
  });
  $('#review-prev').addEventListener('click', () => stepReview(-1));
  $('#review-next').addEventListener('click', () => stepReview(1));
  $('#review-close').addEventListener('click', closeReview);
  $<HTMLInputElement>('#trade-rr').addEventListener('change', (e) => {
    tradeRR = (e.target as HTMLInputElement).checked;
    applyTradeRR();
    void saveAppSettings({ tradeRR });
  });
  $('#live').addEventListener('click', (e) => {
    // 横のスイッチは「いつもライブ」の入・切
    if ((e.target as Element).closest('.live-sw')) return toggleAlwaysLive();
    if (live) return setLive(false);
    if (!manifest?.symbols[md.symbol]?.titan) toast('この銘柄は MT4 の 1 分足がまだ届いていないので、手元のデータの最後まで進むだけです');
    setLive(true);
    void pollBars();
  });
  $('#live').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    toggleAlwaysLive();
  });
  $('#live-resume').addEventListener('click', () => {
    setLive(true);
    void pollBars();
  });
  $('#fwd-bar').addEventListener('click', (e) => (e.shiftKey ? stepMin(1) : stepBar(1)));
  $('#back-bar').addEventListener('click', (e) => (e.shiftKey ? stepMin(-1) : stepBar(-1)));
  speedEl.addEventListener('input', () => {
    state.speed = Number(speedEl.value);
    $('#speed-label').textContent = speedLabel(SPEEDS[state.speed]);
    save();
  });
  $<HTMLInputElement>('#pause-on-fill').addEventListener('change', (e) => {
    state.pauseOnFill = (e.target as HTMLInputElement).checked;
    save();
  });
  $('#jump-btn').addEventListener('click', jump);
  $('#jump').addEventListener('keydown', (e) => e.key === 'Enter' && jump());

  document.querySelectorAll<HTMLButtonElement>('#terminal-tabs button[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      // たたんでいるときにタブを押したら開く
      if (termCollapsed) setTermCollapsed(false);
      state.terminalTab = b.dataset.tab!;
      renderTerminal(true);
      save();
    }),
  );
  // 読み込んでいる範囲より前の取引の行にマウスを乗せたら、その辺りを先に読んでおく
  termBody.addEventListener('mouseover', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-ticket]');
    if (!row || row.dataset.prefetched) return;
    row.dataset.prefetched = '1';
    const ticket = Number(row.dataset.ticket);
    if (row.dataset.kind === 'history') {
      const h = shownAccount().history.find((x) => x.kind === 'trade' && x.ticket === ticket && x.closeTime === Number(row.dataset.close));
      if (h?.kind === 'trade') prefetchTrade(h.openTime, h.closeTime);
    } else if (row.dataset.kind === 'mt4') {
      const t = mt4Trades().find((x) => x.ticket === ticket);
      if (t) prefetchTrade(mt4ToUtc(t.openServer), t.closeServer === null ? mt4ToUtc(t.openServer) : mt4ToUtc(t.closeServer));
    }
  });
  termBody.addEventListener('dblclick', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-ticket]');
    if (!row) return;
    // ダブルクリックで選んだ取引の行も、矢印で選んだときと同じく色を付けたままにする（縦線と一緒に消える）
    const kind = row.dataset.kind;
    pickedRow = kind === 'history' || kind === 'mt4' ? `tr[data-kind="${kind}"][data-ticket="${row.dataset.ticket}"]${kind === 'history' ? `[data-close="${row.dataset.close}"]` : ''}` : null;
    markPickedRow();
    if (row.dataset.kind === 'mt4') jumpToTrade(Number(row.dataset.ticket));
    else if (row.dataset.kind === 'history') void showHistoryTrade(Number(row.dataset.ticket), Number(row.dataset.close));
    else openModifyDialog(Number(row.dataset.ticket));
  });
  // 成績タブの敗因別・勝因別の行をドラッグして、一覧の並びを変える（行の上半分に落とすとその上、下半分なら下。札を付ける欄の並びも同じ）
  let dragReason: { id: string; win: string } | null = null;
  const reasonDropAt = (e: DragEvent) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr.reason-row');
    if (!row || !dragReason || row.dataset.win !== dragReason.win) return null;
    const r = row.getBoundingClientRect();
    return { row, after: e.clientY > r.top + r.height / 2 };
  };
  const clearReasonDrop = () => termBody.querySelectorAll('.rs-drop-before, .rs-drop-after').forEach((x) => x.classList.remove('rs-drop-before', 'rs-drop-after'));
  termBody.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr.reason-row');
    dragReason = row ? { id: row.dataset.reason!, win: row.dataset.win! } : null;
    if (dragReason && e.dataTransfer) {
      e.dataTransfer.setData('text/plain', dragReason.id);
      e.dataTransfer.effectAllowed = 'move';
    }
  });
  termBody.addEventListener('dragover', (e) => {
    const at = reasonDropAt(e);
    clearReasonDrop();
    if (!at) return;
    e.preventDefault();
    at.row.classList.add(at.after ? 'rs-drop-after' : 'rs-drop-before');
  });
  termBody.addEventListener('dragend', () => {
    dragReason = null;
    clearReasonDrop();
  });
  termBody.addEventListener('drop', (e) => {
    const at = reasonDropAt(e);
    const from = dragReason;
    clearReasonDrop();
    dragReason = null;
    if (!at || !from) return;
    e.preventDefault();
    const to = at.row.dataset.reason!;
    if (to === from.id) return;
    // 表に出ていない（まだ付けていない）札は、一覧の中の位置のまま
    const win = from.win === '1';
    const list = reasonKind(win).list;
    const moved = list.find((r) => r.id === from.id);
    if (!moved) return;
    const rest = list.filter((r) => r.id !== from.id);
    rest.splice(rest.findIndex((r) => r.id === to) + (at.after ? 1 : 0), 0, moved);
    setReasons(win, rest);
    saveTags();
    renderTerminal(true);
  });
  termBody.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    const action = target?.dataset.action;
    // 行の右端の ✕: ポジションは全部決済、待機注文は削除
    if (action === 'close') act({ kind: 'close', ticket: Number(target!.dataset.ticket) });
    if (action === 'cancel') act({ kind: 'cancel', ticket: Number(target!.dataset.ticket) });
    if (action === 'mt4-load') $('#mt4-file').click();
    if (action === 'stats-src') {
      state.statsSource = target!.dataset.src as 'virtual' | 'mt4';
      renderTerminal(true);
      save();
    }
    if (action === 'reason-trade' || action === 'reason-tag') {
      // 同じ行（札の行・「札の無い負け」の行）の注文番号の並びを覚えて、チャートの上の帯で順に見られるようにする
      startReview(target!);
      const kind = target!.dataset.kind as 'history' | 'mt4';
      const ticket = Number(target!.dataset.ticket);
      const close = Number(target!.dataset.close);
      const { clientX: x, clientY: y } = e;
      void openArrowTrade(kind === 'mt4' ? { kind, ticket } : { kind, ticket, close }).then(() => {
        if (action === 'reason-tag') openTagPickerFor(kind, ticket, close, x, y);
      });
    }
    if (action === 'tp-sim' && !tpSim?.running) void runTpSim();
    if (action === 'stats-hours-all') setStatsHours(ALL_HOURS);
    if (action === 'export-csv') exportStats('csv');
    if (action === 'export-html') exportStats('html');
    if (action === 'mt4-auto') void startMt4Auto();
    if (action === 'history-sort') {
      const order = ['time', 'loss', 'win'] as const;
      state.historySort = order[(order.indexOf(state.historySort ?? 'time') + 1) % 3];
      renderTerminal(true);
      save();
    }
    if (action === 'mt4-sort') {
      state.mt4OldestFirst = !state.mt4OldestFirst;
      renderTerminal(true);
      save();
    }
    if (action === 'mt4-clear' && confirm('読み込んだ MT4 の履歴を消しますか？')) {
      state.mt4 = null;
      mt4Changed();
      refresh();
      renderTerminal(true);
    }
  });
  termBody.addEventListener('change', (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.dataset.action === 'stats-hours') setStatsHours({ ...statsHours, [el.dataset.end === 'to' ? 'to' : 'from']: Number(el.value) });
    if (el.dataset.action === 'mt4-month' && state.mt4) {
      state.mt4.month = el.value || undefined;
      mt4Changed();
      void detectMt4ForSymbol().then(() => {
        refresh();
        renderTerminal(true);
        save(true);
      });
    }
  });
  $<HTMLInputElement>('#mt4-file').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) loadMt4File(file).catch((err) => toast(`読み込めませんでした: ${err instanceof Error ? err.message : err}`));
  });

  // 設定（インジケーター・図形の色と線の太さ・フィボの水準・定型・キー）は 1 つのボタンにまとめ、画面の上のタブで切り替える
  $('#settings-btn').addEventListener('click', () => openSettings(lastSettingsTab));
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.set-tabs [data-set]');
    if (b) switchSettings(b.dataset.set as SettingsTab);
  });
  $('#line-on').addEventListener('change', (e) => {
    lineAlert = (e.target as HTMLInputElement).checked;
    void saveAppSettings({ lineAlert });
  });
  $('#line-test').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('#line-test');
    b.disabled = true;
    const r = (await fetch('/api/line', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then((x) => x.json())
      .catch(() => ({ error: '開発サーバーに届きません' }))) as { ok?: boolean; error?: string };
    b.disabled = false;
    if (r.ok) await showLineStatus('送りました。');
    else $('#line-status').textContent = `送れませんでした: ${r.error}`;
  });
  $('#color-reset').addEventListener('click', () => openColorDialog({}, {}));
  $('#color-apply').addEventListener('click', () => {
    const colors: Record<string, string> = {};
    document.querySelectorAll<HTMLInputElement>('#color-table input[data-tf]').forEach((el) => (colors[el.dataset.tf!] = el.value));
    state.tfColors = colors;
    const widths: Record<string, number> = {};
    document.querySelectorAll<HTMLSelectElement>('#width-table select[data-kind]').forEach((el) => (widths[el.dataset.kind!] = Number(el.value)));
    state.lineWidths = widths;
    for (const p of panes) p.drawings.refresh();
    $<HTMLDialogElement>('#color-dialog').close();
    save();
  });
  $('#keys-reset').addEventListener('click', () => openKeysDialog(resolveKeymap(undefined)));
  $('#keys-apply').addEventListener('click', () => {
    keymap = keyDraft;
    keyIndex = commandIndex(resolveKeymap(keyDraft));
    void saveAppSettings({ keymap: keyDraft });
    $<HTMLDialogElement>('#keys-dialog').close();
  });
  $('#keys-table').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.key-slot');
    if (!b) return;
    keyWaiting = { id: b.dataset.id!, slot: Number(b.dataset.slot) };
    renderKeysDialog();
  });
  const keysDlg = $<HTMLDialogElement>('#keys-dialog');
  // 枠を作り直すとフォーカスが外れるので、ページ全体で先に受け取る
  window.addEventListener(
    'keydown',
    (e) => {
      if (!keysDlg.open || !keyWaiting) return;
      e.preventDefault();
      e.stopPropagation();
      // Esc はやめる、Delete・Backspace は空にする
      if (e.key === 'Escape') {
        keyWaiting = null;
        renderKeysDialog();
      } else if (e.key === 'Delete' || e.key === 'Backspace') assignKey(null);
      else {
        const k = keyOf(e);
        if (k) assignKey(k);
        else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) renderKeysDialog(`${e.metaKey ? '⌘ の付いたキー' : e.key} は使えません`);
      }
    },
    true,
  );
  // キーを待っている間の Esc でダイアログを閉じない
  keysDlg.addEventListener('cancel', (e) => {
    if (keyWaiting) e.preventDefault();
  });
  $('#levels-reset').addEventListener('click', () => openLevelsDialog((k) => DEFAULT_LEVELS[k]));
  $('#levels-apply').addEventListener('click', applyLevelsDialog);
  // 入力中の Enter は「適用」（何もしないとキャンセルで閉じてしまう）
  $('#levels-dialog').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') return;
    e.preventDefault();
    applyLevelsDialog();
  });
  $('#levels-dialog').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.classList.contains('levels-add')) {
      const table = $(`#levels-${b.dataset.kind}`);
      table.insertAdjacentHTML('beforeend', levelRow(''));
      [...table.querySelectorAll<HTMLInputElement>('input')].pop()?.focus();
    } else if (b.closest('td')) b.closest('tr')?.remove();
  });
  $('#ind-reset').addEventListener('click', () => openIndicatorDialog(structuredClone(DEFAULT_INDICATORS)));
  $('#ind-apply').addEventListener('click', () => {
    applyRciZoneFromDialog();
    applyIndicators([active.tf], readIndicatorDialog());
    $<HTMLDialogElement>('#ind-dialog').close();
  });
  $('#ind-copy-all').addEventListener('click', () => {
    if (!confirm(`この設定を M1〜MN のすべての時間足に使いますか？（ほかの時間足の今の設定は上書きされます）`)) return;
    applyRciZoneFromDialog();
    applyIndicators(Object.keys(TIMEFRAMES), readIndicatorDialog());
    $<HTMLDialogElement>('#ind-dialog').close();
  });
  termBody.addEventListener('contextmenu', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-ticket]');
    if (!row) return;
    e.preventDefault();
    // 決済した取引は、敗因の札を付ける
    if (row.dataset.kind === 'history' || row.dataset.kind === 'mt4') {
      if (row.dataset.kind === 'mt4' && mt4Trades().find((x) => x.ticket === Number(row.dataset.ticket))?.closeServer == null) return;
      openTagPickerFor(row.dataset.kind, Number(row.dataset.ticket), Number(row.dataset.close), e.clientX, e.clientY);
      return;
    }
    const ticket = Number(row.dataset.ticket);
    const items: [string, () => void][] =
      row.dataset.kind === 'position'
        ? [
            ['決済', () => act({ kind: 'close', ticket })],
            ['注文変更', () => openModifyDialog(ticket)],
          ]
        : [
            ['注文変更', () => openModifyDialog(ticket)],
            ['注文削除', () => act({ kind: 'cancel', ticket })],
          ];
    items.push(['新規注文', () => openOrderDialog()]);
    showMenu(e.clientX, e.clientY, items);
  });
  document.addEventListener('mousedown', (e) => {
    if (!ctxMenu.contains(e.target as Node)) ctxMenu.hidden = true;
  });

  // ターミナルの高さ。この機器（Mac・iPad）ごとに覚える（プロジェクトの値は、この機器でまだ決めていないときの初めの値）。
  // 画面の小さい iPad で Mac と同じ高さにすると、チャートが半分ほどになった（2026-11-23）
  const term = $('#terminal');
  const TERM_KEY = 'fxp.terminalHeight';
  const termMax = () => Math.max(60, window.innerHeight - 200);
  let termHeight = (() => {
    try {
      return Number(localStorage.getItem(TERM_KEY)) || state.terminalHeight;
    } catch {
      return state.terminalHeight;
    }
  })();
  const applyTermHeight = () => (term.style.height = `${Math.max(60, Math.min(termMax(), termHeight))}px`);
  applyTermHeight();
  // たたむ・開く（チャートを大きく見るため。2026-12-17）。これもこの機器ごとに覚える
  try {
    termCollapsed = localStorage.getItem(TERM_COLLAPSED_KEY) === '1';
  } catch {
    /* 覚えていなければ開いておく */
  }
  setTermCollapsed(termCollapsed, false);
  $('#term-toggle').addEventListener('click', () => setTermCollapsed(!termCollapsed));
  window.addEventListener('resize', applyTermHeight);
  // マウスでも指でも動かせるように pointer で受ける（iPad の Safari は、mousedown のままだとドラッグを画面のスクロールに取られた）
  const splitter = $('#splitter');
  // 境目のダブルクリックでもたたむ・開く
  splitter.addEventListener('dblclick', () => setTermCollapsed(!termCollapsed));
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    // たたんでいるときに境目をつかんだら、開いてから高さを変える
    if (termCollapsed) setTermCollapsed(false);
    splitter.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      termHeight = Math.max(60, Math.min(termMax(), window.innerHeight - ev.clientY - 5));
      applyTermHeight();
    };
    const up = () => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', up);
      splitter.removeEventListener('pointercancel', up);
      try {
        localStorage.setItem(TERM_KEY, String(Math.round(termHeight)));
      } catch {
        /* 覚えられなくても、今の画面では効いている */
      }
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
    splitter.addEventListener('pointercancel', up);
  });

  document.addEventListener('keydown', onKey);
  // 長い時間足はキーを押している間だけ重ねる（Shift などを先に離しても、同じ位置のキーを離したときにやめる）
  document.addEventListener('keyup', (e) => htfKey && e.code === htfKey && setHtf(null));
  window.addEventListener('blur', () => htfKey && setHtf(null));
  window.addEventListener('beforeunload', () => save(true));
  // 別のアプリに切り替えたときもすぐ書く（閉じる直前の分がファイルに届かないことがあるため）
  document.addEventListener('visibilitychange', () => document.hidden && save(true));
  // 専用アプリ（scripts/mac/app）が終了する前に呼ぶ。保存がファイルに届くまで待てるように Promise を返す
  Object.assign(window, {
    __fxpFlush: async () => {
      save(true);
      await flushSave();
    },
  });
}

function showMenu(x: number, y: number, items: [string, () => void][]) {
  ctxMenu.innerHTML = '';
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', () => {
      ctxMenu.hidden = true;
      fn();
    });
    ctxMenu.append(b);
  }
  ctxMenu.style.left = `${x}px`;
  ctxMenu.style.top = `${y}px`;
  ctxMenu.hidden = false;
  // 下・右にはみ出すときは、収まる所へ寄せる（RCI の欄は画面の下の方にある）
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = `${Math.max(0, Math.min(x, innerWidth - r.width - 4))}px`;
  ctxMenu.style.top = `${Math.max(0, Math.min(y, innerHeight - r.height - 4))}px`;
}

async function jump() {
  const t = fromLocalInput($<HTMLInputElement>('#jump').value, state.zone, rule);
  if (!Number.isFinite(t)) return toast('日時を入力してください');
  // 途中の約定も計算しながら、その日時まで進む・戻る
  await travel(t);
}

/** キーボードのショートカット（「ショートカット」の画面で変えられる。src/ui/keys.ts） */
/** キーボードのショートカット（全部のプロジェクトで共通。src/appSettings.ts） */
let keymap: Record<string, string[]> | undefined;
/** 簡易メモ（ツールバーの「📝 メモ」。全部のプロジェクトで共通） */
let notebook: NoteBook = { folders: [], notes: [] };
/** マグネット（全部のプロジェクトで共通） */
let magnetOn = false;
function setMagnet(on: boolean, persist = true) {
  magnetOn = on;
  for (const p of panes) p.drawings.magnet = on;
  $('#magnet-btn').setAttribute('aria-pressed', String(on));
  if (persist) {
    toast(on ? 'マグネット: 入（近くの足の始値・高値・安値・終値に吸い付きます）' : 'マグネット: 切');
    void saveAppSettings({ magnet: on });
  }
}
/** 図形の色を変えるときに並べる色（全部のプロジェクトで共通） */
let palette: string[] = DEFAULT_PALETTE;
/** 図形の太さ・線の種類の欄の場所（全部のプロジェクトで共通） */
let styleBarPos: { right: number; top: number } | null = null;
/** 札を付ける欄の大きさ（全部のプロジェクトで共通） */
let tagPickerSize: { w: number; h: number } | null = null;
let countdownStyle: CountdownStyle = DEFAULT_COUNTDOWN;
/** RCI の 0 付近を背景で知らせる設定（全部のプロジェクトで共通） */
let rciZoneCfg: RciZoneConfig = DEFAULT_RCI_ZONE;
let keyIndex = commandIndex(resolveKeymap(undefined));

// ---------------- 成績の並びを順に見る ----------------
// 成績タブの札の行の注文番号を押すと、その行の注文番号を全部覚え、チャートの上の帯（◀ 3 / 34 ▶）とキー（, .）で
// 前後の取引へ動く（1 つ見るたびに成績タブへ戻って次の番号を押さなくてよいように。2026-11-19）
interface ReviewItem {
  action: string;
  kind: 'history' | 'mt4';
  ticket: number;
  close: number;
}
let review: { label: string; items: ReviewItem[]; i: number } | null = null;

function startReview(link: HTMLElement) {
  const box = link.closest('td.tickets, p.hint');
  if (!box) return;
  const items = [...box.querySelectorAll<HTMLElement>('a[data-action]')].map((a) => ({
    action: a.dataset.action!,
    kind: a.dataset.kind as 'history' | 'mt4',
    ticket: Number(a.dataset.ticket),
    close: Number(a.dataset.close),
  }));
  const i = items.findIndex((x) => x.ticket === Number(link.dataset.ticket) && x.close === Number(link.dataset.close));
  if (i < 0 || items.length < 2) {
    closeReview();
    return;
  }
  // 名前: 札の行なら「敗因 23.6」、「札の無い負け」なら説明の文の頭
  const row = box.closest('tr');
  const card = box.closest('section')?.querySelector('h3')?.textContent?.replace(/別$/, '').replace(/（.*$/, '') ?? '';
  const label = row ? `${card} ${row.querySelector('td')?.textContent ?? ''}` : (box.textContent ?? '').replace(/:.*$/s, '');
  review = { label: label.trim(), items, i };
  renderReview();
}

function renderReview() {
  const bar = $('#review-bar');
  bar.hidden = !review;
  if (!review) return;
  $('#review-label').textContent = review.label;
  $('#review-pos').textContent = `#${review.items[review.i].ticket}（${review.i + 1} / ${review.items.length}）`;
  $<HTMLButtonElement>('#review-prev').disabled = review.i === 0;
  $<HTMLButtonElement>('#review-next').disabled = review.i === review.items.length - 1;
}

function closeReview() {
  review = null;
  renderReview();
}

function stepReview(d: number) {
  if (!review) return;
  const i = review.i + d;
  if (i < 0 || i >= review.items.length) return;
  review.i = i;
  renderReview();
  const it = review.items[i];
  void openArrowTrade(it.kind === 'mt4' ? { kind: it.kind, ticket: it.ticket } : { kind: it.kind, ticket: it.ticket, close: it.close }).then(() => {
    // 「札の無い負け」の並びなら、続けて札を付ける欄も開く（帯のすぐ下に）
    if (it.action === 'reason-tag' && review?.items[review.i] === it) {
      const r = $('#review-bar').getBoundingClientRect();
      openTagPickerFor(it.kind, it.ticket, it.close, r.left, r.bottom + 8);
    }
  });
}

function runCommand(id: string) {
  if (id.startsWith('tf:')) return setTf(id.slice(3) as Timeframe);
  if (id === 'tool:trend-dotted') return toggleTool('trend', 'dotted');
  if (id.startsWith('tool:')) return toggleTool(id.slice(5) as DrawingKind);
  switch (id) {
    case 'play':
      return togglePlay();
    case 'reviewPrev':
      return stepReview(-1);
    case 'reviewNext':
      return stepReview(1);
    case 'fwd':
      return stepBar(1);
    case 'back':
      return stepBar(-1);
    case 'fwdMin':
      return stepMin(1);
    case 'backMin':
      return stepMin(-1);
    case 'tfUp':
    case 'tfDown': {
      // 隠した時間足は飛ばす（今の時間足が隠したものでも、その前後の表示している時間足へ）
      const all = Object.keys(TIMEFRAMES) as Timeframe[];
      const now = all.indexOf(active.tf);
      const shown = shownTfs();
      const next = id === 'tfUp' ? shown.find((tf) => all.indexOf(tf) > now) : shown.reverse().find((tf) => all.indexOf(tf) < now);
      return next && setTf(next);
    }
    case 'zoomIn':
      return active.zoom(1.25);
    case 'zoomOut':
      return active.zoom(0.8);
    case 'zoomReset':
      for (const p of visiblePanes()) p.resetZoom();
      return;
    case 'toNow':
      return scrollToNow();
    case 'crosshair':
      return setCrosshair(!crosshairOn);
    case 'terminal':
      return setTermCollapsed(!termCollapsed);
    case 'magnet':
      return setMagnet(!magnetOn);
    case 'shots':
      return void takeShots();
    case 'newOrder':
      return openOrderDialog();
    case 'easyOrder':
      return $('#easyorder-btn').click();
  }
}

/** 描画ツールを選ぶ。もう一度押すとやめる */
/** ツールを選ぶ・やめる。style を渡すと、その線の種類で描く（「トレンドライン（点線）」のコマンド） */
function toggleTool(tool: DrawingKind, style: LineKind | null = null) {
  const d = panes[0].drawings;
  const next = d.tool === tool && d.toolStyle === style ? null : tool;
  for (const p of panes) p.drawings.setTool(next, style);
}

/** 長い時間足を重ねているときの、押しているキー（離すとやめる） */
let htfKey: string | null = null;
function setHtf(code: string | null) {
  htfKey = code;
  for (const p of panes) p.setHtf(code !== null);
}

function onKey(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.querySelector('dialog[open]')) return;
  // ⌘Z で図形の操作を元に戻す、⌘⇧Z でやり直す（Finder などと同じ。文字を打っている欄の中では、その欄の取り消し）
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === 'KeyZ') {
    e.preventDefault();
    undoDrawing(e.shiftKey);
    return;
  }
  // ⌘C（コピー）などは keyOf が null を返すので邪魔しない
  const k = keyOf(e);
  const cmd = k && keyIndex.get(k);
  if (cmd === 'htf') {
    e.preventDefault();
    if (!htfKey) setHtf(e.code);
    return;
  }
  if (cmd) {
    runCommand(cmd);
    e.preventDefault();
    return;
  }
  switch (e.key) {
    case 'Delete':
    case 'Backspace':
      // ポリラインを描いている途中なら最後の 1 本だけを取り消す。それ以外は選んでいる図形を消す
      if (!panes.some((p) => p.drawings.undoPolyPoint()) && ![active, ...panes.filter((p) => p !== active)].some((p) => p.drawings.deleteSelected())) return;
      break;
    case 'Enter':
      // 描いている途中のポリラインを終える
      if (!panes.some((p) => p.drawings.finishPoly())) return;
      break;
    case 'Escape':
      setCrosshair(false);
      for (const p of panes) p.drawings.setTool(null);
      clearTradeHighlight();
      ctxMenu.hidden = true;
      return;
    default:
      return;
  }
  e.preventDefault();
}

// ---------------- 取引の指定（口座履歴・MT4 履歴の行のダブルクリック） ----------------

/** 行のダブルクリックで指定している取引の注文番号（縦線を引いている間）。スクショの名前の先頭に付ける */
let highlightTicket: number | null = null;
/** 指定している取引のエントリー〜決済（UTC）。スクショでは時間足ごとに、この期間が収まる拡大率にする */
let highlightRange: { from: number; to: number } | null = null;

function clearTradeHighlight() {
  exitPeek();
  if (pickedRow) {
    pickedRow = null;
    termBody.querySelectorAll('tr.row-picked').forEach((r) => r.classList.remove('row-picked'));
  }
  if (highlightTicket === null) return;
  shownTradeRR = null;
  applyTradeRR();
  highlightTicket = null;
  highlightRange = null;
  for (const p of panes) p.overlay.setHighlight(null);
}

// ---------------- スクショ（📷） ----------------
// 今のチャートを H1 → M15 → M5 → M1 に切り替えながら 4 枚撮り、元の時間足に戻す。
// 上に「銘柄・時間足・リプレイの日時」の帯を付けて、保存先の screenshots/<プロジェクト名>/ に PNG で入れる（開発サーバーが書く）

const DEFAULT_SHOT_TFS: Timeframe[] = ['H1', 'M15', 'M5', 'M1'];
/** 撮る時間足（📷 を右クリックしてチェックで選ぶ。全部のプロジェクトで共通） */
let shotTfs: Timeframe[] = DEFAULT_SHOT_TFS;
const TF_ORDER = Object.keys(TIMEFRAMES) as Timeframe[];
/** 撮る順（長い時間足から） */
const shotOrder = () => TF_ORDER.filter((tf) => shotTfs.includes(tf)).reverse();

/** 今のプロジェクトのスクショの保存先を Finder で開く */
function openShotFolder() {
  void fetch('/api/screenshots/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: currentMeta().name }) });
}

/** 📷 のダブルクリック: 撮る時間足のチェックと、保存先のフォルダを開くボタン */
function openShotMenu() {
  document.querySelector('.shot-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'shot-menu';
  menu.innerHTML =
    '<div class="sm-head">撮る時間足</div>' +
    TF_ORDER.map((tf) => `<label><input type="checkbox" value="${tf}" ${shotTfs.includes(tf) ? 'checked' : ''} /> ${tf}</label>`).join('') +
    '<button type="button" class="sm-open">保存先のフォルダを開く</button>';
  const r = $('#shots-btn').getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - 180, r.left))}px`;
  document.body.append(menu);
  menu.addEventListener('change', () => {
    const picked = [...menu.querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value as Timeframe);
    // 1 つも無いと撮れないので、最後の 1 つは外せない
    if (!picked.length) {
      (menu.querySelector<HTMLInputElement>(`input[value="${shotTfs[0]}"]`) ?? menu.querySelector('input'))!.checked = true;
      return;
    }
    shotTfs = picked;
    void saveAppSettings({ shotTfs: picked });
  });
  menu.querySelector('.sm-open')!.addEventListener('click', () => {
    openShotFolder();
    menu.remove();
  });
  const close = (e: Event) => {
    if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menu.contains(e.target as Node)) {
      menu.remove();
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', close, true);
    }
  };
  setTimeout(() => {
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', close, true);
  });
}
let shooting = false;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/** 時間足を変えたあと、描き終わる（裏で読み込むインジケーター用の過去データも含めて）まで待つ */
async function settle() {
  await nextFrame();
  for (let i = 0; i < 40 && loadingHistory; i++) await new Promise((r) => setTimeout(r, 100));
  await nextFrame();
  await new Promise((r) => setTimeout(r, 150));
}

/** チャートの画像の上に、銘柄・時間足・日時の帯を足す */
function withHeader(chart: HTMLCanvasElement, title: string): HTMLCanvasElement {
  // 画像は画面の倍率（Retina なら 2 倍）で撮れるので、帯の文字も同じ倍率にする
  const scale = window.devicePixelRatio || 1;
  const band = Math.round(26 * (scale || 1));
  const out = document.createElement('canvas');
  out.width = chart.width;
  out.height = chart.height + band;
  const ctx = out.getContext('2d')!;
  const bg = getComputedStyle(document.body).backgroundColor || '#0d1117';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.fillStyle = '#e6edf3';
  ctx.font = `${Math.round(14 * (scale || 1))}px system-ui, -apple-system, 'Hiragino Sans', sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText(title, Math.round(10 * (scale || 1)), band / 2);
  ctx.drawImage(chart, 0, band);
  return out;
}

async function takeShots() {
  if (shooting) return;
  shooting = true;
  setPlaying(false);
  const pane = active;
  const back = pane.tf;
  // 選んでいる図形のつまみや右上の欄は写さない
  for (const p of panes) {
    p.drawings.selectedId = null;
    p.drawings.refresh();
  }
  const when = formatTime(md.bid[cursor].t + 60_000, state.zone, rule);
  const stamp = when.replace(/[.:]/g, '').replace(' ', '_');
  const sym = md.symbol.toUpperCase();
  const zone = state.zone === 'jst' ? '日本時間' : 'サーバー時間';
  const files: { name: string; data: string }[] = [];
  // 行のダブルクリックで取引を指定していれば、その注文番号を名前の先頭に付ける（Finder で注文番号ごとにまとまる）
  const ticket = highlightTicket;
  const prefix = ticket === null ? '' : `#${ticket}_`;
  // 取引を指定していれば、時間足ごとにその取引が収まる拡大率で撮り、終わったら元の見え方に戻す
  const range = ticket === null ? null : highlightRange;
  const view = pane.viewState();
  toast('スクショを撮っています…');
  try {
    const order = shotOrder();
    for (const tf of order) {
      if (pane.tf !== tf) setTf(tf);
      if (range) {
        await settle();
        pane.fitTimeRange(range.from, range.to);
      }
      await settle();
      const img = withHeader(pane.chart.takeScreenshot(), `${ticket === null ? '' : `#${ticket}    `}${sym}  ${tf}    ${when}（${zone}）    ${currentMeta().name}`);
      // Finder の名前順で M1 → M5 → M15 → H1 と並ぶように、時間足の前に短い順の番号を付ける
      // Finder の名前順で短い時間足から並ぶように、短い順の番号を付ける
      const n = [...order].reverse().indexOf(tf) + 1;
      files.push({ name: `${prefix}${stamp}_${sym}_${n}_${tf}`, data: img.toDataURL('image/png') });
    }
  } finally {
    if (pane.tf !== back) setTf(back);
    if (range) pane.renderAt(view.anchor, view.spacing);
    shooting = false;
  }
  try {
    const res = await fetch('/api/screenshots', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: currentMeta().name, files }) });
    if (!res.ok) throw new Error(String(res.status));
    const { dir } = (await res.json()) as { dir: string };
    const which = ticket === null ? '注文番号なし' : `#${ticket} として`;
    toast(`スクショを ${which} ${files.length} 枚保存しました（${dir.replace(/^.*\/fx_practice\//, '')}）── クリックでフォルダを開く`, openShotFolder);
  } catch {
    // サーバーに届かなければ、ブラウザのダウンロードで保存する
    for (const f of files) {
      const a = document.createElement('a');
      a.href = f.data;
      a.download = `${f.name}.png`;
      a.click();
    }
    toast('サーバーに届かなかったので、ダウンロードで保存しました');
  }
}

// ---------------- 図形の取り消し（⌘Z）・やり直し（⌘⇧Z） ----------------
// 図形が変わるたび（描く・消す・動かす・色や太さ・全消去）に、変わる前の図形を覚えておく。今の銘柄の図形だけ。
// 注文やリプレイの時刻は対象外（そちらは ← で戻して計算し直す）

const UNDO_MAX = 100;
let undoStack: string[] = [];
let redoStack: string[] = [];
/** 今の図形（JSON）。次に変わったとき、これを「戻す先」として覚える */
let drawingsSnapshot = '[]';

function resetDrawingHistory() {
  undoStack = [];
  redoStack = [];
  drawingsSnapshot = JSON.stringify(state.drawings[md.symbol] ?? []);
}

function recordDrawingChange() {
  const now = JSON.stringify(state.drawings[md.symbol] ?? []);
  if (now === drawingsSnapshot) return;
  undoStack.push(drawingsSnapshot);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  redoStack = [];
  drawingsSnapshot = now;
}

function undoDrawing(redo = false) {
  const from = redo ? redoStack : undoStack;
  const to = redo ? undoStack : redoStack;
  const prev = from.pop();
  if (prev === undefined) return toast(redo ? 'やり直せる図形の操作はありません' : '元に戻せる図形の操作はありません');
  to.push(drawingsSnapshot);
  const list = JSON.parse(prev) as Drawing[];
  state.drawings[md.symbol] = list;
  for (const p of panes) p.drawings.setDrawings(withAlerts(list));
  drawingsSnapshot = prev;
  toast(redo ? '図形の操作をやり直しました（⌘Z で元に戻す）' : '図形の操作を元に戻しました（⌘⇧Z でやり直す）');
  save();
}

// ---------------- 起動 ----------------
async function start() {
  const [store, settings] = await Promise.all([initStore(), loadAppSettings()]);
  state = { ...defaultState(), ...loadState() };
  // キーの設定は全部のプロジェクトで共通。共通の設定がまだ無ければ（以前はプロジェクトごと）、今のプロジェクトの設定を共通にする
  keymap = settings.keymap ?? state.keymap;
  styleBarPos = settings.styleBarPos ?? null;
  tagPickerSize = settings.tagPickerSize ?? null;
  countdownStyle = settings.countdown ?? DEFAULT_COUNTDOWN;
  tradeRR = settings.tradeRR ?? true;
  lineAlert = !!settings.lineAlert;
  statsHours = settings.statsHours ?? ALL_HOURS;
  rciZoneCfg = { ...DEFAULT_RCI_ZONE, ...settings.rciZone };
  rciMonitorCfg = { ...DEFAULT_RCI_MONITOR, ...settings.rciMonitor };
  $<HTMLInputElement>('#trade-rr').checked = tradeRR;
  for (const p of panes) p.applyCountdownStyle();
  palette = settings.palette ?? DEFAULT_PALETTE;
  shotTfs = (settings.shotTfs as Timeframe[] | undefined)?.filter((tf) => tf in TIMEFRAMES) ?? DEFAULT_SHOT_TFS;
  if (!shotTfs.length) shotTfs = DEFAULT_SHOT_TFS;
  notebook = notebookFrom(settings.notebook, settings.quickNotes);
  favorites = settings.favorites ?? [];
  lossReasons = settings.lossReasons ?? DEFAULT_LOSS_REASONS;
  winReasons = settings.winReasons ?? DEFAULT_WIN_REASONS;
  tradeTags = settings.tradeTags ?? {};
  if (!settings.keymap && state.keymap) void saveAppSettings({ keymap: state.keymap });
  keyIndex = commandIndex(resolveKeymap(keymap));
  migratePanes();
  createPanes();
  setMagnet(!!settings.magnet, false);
  manifest = await loadManifest();
  const symbols = orderSymbols(manifest ? Object.keys(manifest.symbols).filter((s) => manifest!.symbols[s].months.length) : [], settings.symbolOrder);
  if (!manifest || symbols.length === 0) {
    manifest = null;
    symbolEl.hidden = true;
  }
  for (const s of symbols) symbolEl.add(new Option(s.toUpperCase(), s));
  placeRightColumn(symbolEl, settings.symbolRight);
  if (manifest && !symbols.includes(state.symbol)) {
    state.symbol = symbols.includes('usdjpy') ? 'usdjpy' : symbols[0];
    state.test = null;
  }
  symbolEl.value = state.symbol;
  symbolMenu.refresh();

  // 前回の続きなら、今の時刻の辺りを読み込む（口座は保存した区切りから計算するので、検証の最初まで読まなくてよい）
  const resume = state.test && state.cursor ? state.cursor : null;
  await openSymbol(state.symbol, resume);

  setupControls();
  setupProjects();
  setupEasyOrder();
  $<HTMLSelectElement>('#zone').value = state.zone;
  speedEl.value = String(state.speed);
  $('#speed-label').textContent = speedLabel(SPEEDS[state.speed]);
  $<HTMLInputElement>('#pause-on-fill').checked = state.pauseOnFill;
  lotsEl.value = String(state.lots);
  setLayoutQuiet(state.layout ?? '1');

  if (!state.test || md.indexAtOrBefore(state.cursor) < 0) {
    // 初めて開いたとき: データの最後から 5 日前を開始時刻にする
    const startAt = md.bid[Math.max(0, md.bid.length - 1 - 5 * DAY_BARS)].t;
    await startTest(md.symbol, startAt, DEFAULT_BALANCE, DEFAULT_LEVERAGE, DEFAULT_SPREAD_PIPS[md.symbol] ?? 0.5);
  } else {
    cursor = md.indexAtOrBefore(state.cursor);
    await travel(state.cursor);
  }
  $<HTMLInputElement>('#jump').value = toLocalInput(md.bid[cursor].t, state.zone, rule);

  updateStatus(Math.round(performance.now()));
  // 表示が出てから、インジケーターに必要な過去のデータを裏で読み込む（R1 の 1 秒を守るため後回し）
  setTimeout(() => void ensureIndicatorHistory(), 0);
  syncAlwaysLive();
  // 表示が出てから始める（R1）。遠い過去にいれば、読みながら最新まで進む
  if (state.alwaysLive) setTimeout(() => setLive(true), 0);
  watchOtherDevices();
  watchPriceAlerts();
  if (store.lockedBy) toast(`このプロジェクトは別の機器（${store.lockedBy}）でも開いているようです。同時に使うと保存がぶつかります（Dropbox の競合コピーや、片方の変更が消えることがあります）`);
  else if (!store.remote && !storeInfo().error) toast('保存先のフォルダに届かないため、ブラウザの中だけに保存しています');
}

/**
 * 同じプロジェクトを Mac mini と iPad で開いているとき（2026-11-23）:
 * - 別の機器が後から保存していたら、この画面からは書かない（サーバーが断る。state.ts の writeRemoteNow）。帯で知らせて読み直してもらう
 * - 画面に戻ってきたとき・30 秒ごとに見て、別の機器で進んでいて、この画面に書きかけが無ければ、自分で読み直す（⌘R を忘れても最新から続けられる）
 */
const RELOADED_KEY = 'fxp.reloadedForOther';

/**
 * 保存先（Dropbox）を読めないとき（2026-11-28）: 帯で知らせる。サーバーは何も書かない。
 * この画面の分はブラウザの控えに入っていて、読めるようになって読み直すと、新しい方（控え）を使う
 */
let unreadableBar: HTMLElement | null = null;
function showUnreadable(msg: string | null) {
  if (!msg) {
    unreadableBar?.remove();
    unreadableBar = null;
    return;
  }
  if (!unreadableBar) {
    unreadableBar = document.createElement('div');
    unreadableBar.className = 'conflict-bar';
    unreadableBar.innerHTML = '<span></span><button>読み直す</button>';
    unreadableBar.querySelector('button')!.addEventListener('click', () => {
      void flushSave().finally(() => location.reload());
    });
    document.body.append(unreadableBar);
  }
  unreadableBar.querySelector('span')!.textContent =
    `${msg}。保存先には何も書かずに止めています（この画面の分はブラウザの控えに入っています）。直ったら「読み直す」を押してください`;
}

function watchOtherDevices() {
  setUnreadableHandler(showUnreadable);
  if (storeInfo().error) showUnreadable(storeInfo().error);
  setConflictHandler(() => {
    const bar = document.createElement('div');
    bar.className = 'conflict-bar';
    bar.innerHTML = '<span>このプロジェクトは別の機器（iPad など）で後から保存されました。この画面の変更は保存していません（上書きすると、そちらで進めた分が消えるため）</span><button>読み直す</button>';
    bar.querySelector('button')!.addEventListener('click', () => {
      // 読み直す前にこの画面の状態を書きに行かない（断られるだけ）
      leaving = true;
      location.reload();
    });
    document.body.append(bar);
  });
  try {
    if (sessionStorage.getItem(RELOADED_KEY)) {
      sessionStorage.removeItem(RELOADED_KEY);
      toast('別の機器で進んだ分を読み込みました');
    }
  } catch {
    /* 知らせられなくても困らない */
  }
  let checking = false;
  const check = async () => {
    if (checking || document.hidden) return;
    checking = true;
    try {
      if (await remoteChanged()) {
        try {
          sessionStorage.setItem(RELOADED_KEY, '1');
        } catch {
          /* 同上 */
        }
        // 閉じる前の保存（beforeunload）で、古い状態を書きに行かない
        leaving = true;
        navigator.sendBeacon?.('/api/reload-reason', `別の機器（iPad など）でこのプロジェクトが後から保存された（${currentMeta().name}）`);
        location.reload();
      }
    } finally {
      checking = false;
    }
  };
  window.addEventListener('focus', () => void check());
  document.addEventListener('visibilitychange', () => void check());
  setInterval(() => void check(), 30_000);
}

let firstPaintMs = 0;
function updateStatus(ms = firstPaintMs) {
  firstPaintMs = ms;
  const months = md.loadedMonths;
  const range = months.length ? `${months[0]}〜${months[months.length - 1]}` : '';
  // ツールバーが 1 行に収まるよう、ふだん出すのは TitanFX の足の最新と注意だけ。読み込んでいる範囲・表示までの時間（R1）はマウスを乗せると出る
  statusEl.textContent = manifest ? '' : '仮データ（npm run import-data で実データを入れてください）';
  const tips = [
    `${manifest ? md.symbol.toUpperCase() : '仮データ'} ${range} を読み込み中 / 表示まで ${ms} ms`,
    storeInfo().remote ? `プロジェクトの保存先: ${storeInfo().dir}` : 'プロジェクトはブラウザの中だけに保存しています',
  ];
  // MT4 から書き出した直近の足（server/mt4Bars.ts）
  const titan = manifest?.symbols[md.symbol]?.titan;
  if (titan) {
    statusEl.textContent += `TitanFX 〜${formatTime(titan.to, state.zone, rule).slice(5)}`;
    tips.push(`${formatTime(titan.from, state.zone, rule)} からは MT4（TitanFX）の 1 分足、それより前は Dukascopy`);
  }
  if (barsStatus) {
    tips.push(`MT4 の足の共有フォルダ: ${barsStatus.dir}${barsStatus.found ? '' : '（見つかりません）'}`);
    if (barsStatus.error) tips.push(`取り込みのエラー: ${barsStatus.error}`);
    if (barsStatus.liveAt && Date.now() - barsStatus.liveAt < 60_000) tips.push('MT4 から価格が直接届いています（ライブ）');
    // 抜けの修復（EA 1.14 から。10 分ごとに MT4 と足の数を比べる）
    const asked = barsStatus.asked;
    if (asked && Date.now() - asked.at < 30 * 60_000) {
      const n = asked.hours[md.symbol] ?? 0;
      tips.push(n ? `${n} 時間分の 1 分足が抜けていたので、T580 の MT4 に頼みました（${formatTime(asked.at, 'jst', rule).slice(11)}）` : `T580 の MT4 と 1 分足の数を比べて、抜けは無し（${formatTime(asked.at, 'jst', rule).slice(11)}）`);
    }
    const fill = barsStatus.fills?.[md.symbol]?.at(-1);
    if (fill) tips.push(`抜けを埋めました: ${formatTime(fill.from, state.zone, rule).slice(5)}〜${formatTime(fill.to - 60_000, state.zone, rule).slice(5)}（${formatTime(fill.at, 'jst', rule).slice(11)}）`);
    const off = barsStatus.offset;
    if (off && off.mt4 !== off.app) {
      statusEl.textContent += ' ⚠ サーバー時刻';
      tips.push(`MT4 のサーバー時刻は GMT${off.mt4 >= 0 ? '+' : ''}${off.mt4 / 60} 時間、アプリの設定（NY+7）では GMT+${off.app / 60} 時間で合っていません。夏時間の決まりを見直してください（CLAUDE.md）`);
    }
  }
  statusEl.title = tips.join('\n');
}

// ---------------- MT4 の 1 分足（自動取り込み） ----------------
// 開発サーバーが共有フォルダから取り込んだ新しい足を、1 分ごとに見に行って後ろに足す。

interface BarsStatus {
  dir: string;
  found: boolean;
  error: string | null;
  latest: Record<string, number>;
  offset: { mt4: number; app: number; at: number } | null;
  liveAt?: number | null;
  /** 開発サーバーが途中に足を入れた範囲（MT4 の抜けを埋めた。server/mt4Bars.ts） */
  fills?: Record<string, { at: number; from: number; to: number }[]>;
  /** 最後に EA へ頼んだ抜け（銘柄 → 時間の数） */
  asked?: { at: number; hours: Record<string, number> } | null;
}
let barsStatus: BarsStatus | null = null;
/** 銘柄 → 反映した埋め直しの時刻（Mac の時計）。開いたときのものは、もう読み込んだ足に入っている */
const fillSeen = new Map<string, number>();

/** 開発サーバーが MT4 の抜けを埋めたら、開いたままのチャートの、その月を読み直す（⌘R しなくてよい） */
async function applyFills() {
  const fills = barsStatus?.fills ?? {};
  const pending = (sym: string) => {
    const list = fills[sym] ?? [];
    const seen = fillSeen.get(sym);
    const last = list.reduce((m, f) => Math.max(m, f.at), 0);
    if (seen === undefined) {
      fillSeen.set(sym, last);
      return [];
    }
    fillSeen.set(sym, Math.max(seen, last));
    return list.filter((f) => f.at > seen);
  };
  const mdNow = md;
  const mine = pending(md.symbol);
  const forUsd = usd && usd !== md ? pending('usdjpy') : [];
  if (!mine.length && !forUsd.length) return;
  const m = await loadManifest();
  if (!m || md !== mdNow) return;
  manifest = m;
  let added = 0;
  for (const f of mine) added += await md.refill(f.from, f.to);
  if (usd && usd !== md) for (const f of forUsd) await usd.refill(f.from, f.to);
  if (added > 0 && md === mdNow) {
    dataChanged();
    renderChart(false, true);
    refresh();
  }
}

async function pollBars() {
  try {
    const res = await fetch('/api/bars/status', { cache: 'no-store' });
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return;
    barsStatus = (await res.json()) as BarsStatus;
  } catch {
    return;
  }
  const mdNow = md;
  const latest = barsStatus.latest[md.symbol];
  const known = manifest?.symbols[md.symbol]?.titan?.to ?? -Infinity;
  if (manifest && latest && latest > known) {
    const m = await loadManifest();
    if (!m || md !== mdNow) return;
    manifest = m;
    const added = await md.appendLatest(m.symbols[md.symbol]?.months ?? []);
    if (usd && m.symbols.usdjpy) await usd.appendLatest(m.symbols.usdjpy.months);
    if (added > 0 && md === mdNow) {
      dataAppended();
      renderChart(false, true);
      refresh();
      // ライブなら、届いた足まで進む
      if (live) void followLatest();
    }
  }
  await applyFills();
  updateStatus();
  showFeedState();
}

/** ライブなのに、どの銘柄の足も 15 分届いていない（土日も動く BTCUSD があるので、止まっているとみなせる。日曜の休みは除く） */
function showFeedState() {
  const newest = Math.max(0, ...Object.values(barsStatus?.latest ?? {}));
  const server = new Date(Date.now() + serverOffsetMinutes(rule, Date.now()) * 60_000);
  const late = Math.round((Date.now() - newest) / 60_000);
  const stopped = live && newest > 0 && late >= 15 && server.getUTCDay() !== 0;
  $('#feed-banner').hidden = !stopped;
  if (stopped) $('#feed-banner').textContent = `⚠ 価格が ${late} 分届いていません（T580・MT4 が動いているか確かめてください。動いていれば FX Practice を ⌘Q で開き直してください）`;
}

// ---------------- MT4 の取引履歴（自動で読み込む） ----------------
// R_ExportBarsHistory（EA）が、起動したときと取引を建てた・決済したときに書く fx_practice_history.csv を、開発サーバーを通して 1 分ごとに見る。
// 「MT4 履歴」タブで「MT4 から自動で読み込む」にしたプロジェクトだけ。届いた履歴に丸ごと差し替える（重ならない）

/** 最後に読んだ履歴ファイルの更新時刻 */
let historyMtime = 0;

async function fetchHistory(since: number, login = state.mt4?.account): Promise<{ found: boolean; file?: string; mtime?: number; text?: string } | null> {
  try {
    const res = await fetch(`/api/mt4/history?since=${since}${login ? `&account=${login}` : ''}`, { cache: 'no-store' });
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function pollHistory(quiet = true) {
  const m = state.mt4;
  if (!m?.auto) return;
  const r = await fetchHistory(historyMtime);
  if (!r?.found || r.mtime === undefined) return;
  historyMtime = r.mtime;
  if (r.text === undefined || state.mt4 !== m) return;
  if (m.account) {
    // ほかの口座の履歴は決して取り込まない（番号はファイルの中にもある）
    const a = parseMt5Account(r.text);
    if (!a || a.login !== m.account) {
      propError = a ? `届いた履歴の口座（${a.login}）が、このプロジェクトの口座（${m.account}）と違うので取り込みません` : '';
      // 書きかけのファイルなら、次にもう一度読む
      if (!a) historyMtime = 0;
      renderProp();
      return;
    }
    propError = '';
    propAccount = a;
    renderProp();
  }
  const trades = parseHistoryFile('fx_practice_history.csv', r.text);
  if (!trades.length || JSON.stringify(trades) === JSON.stringify(m.trades)) return;
  const closedBefore = m.trades.filter((t) => t.closeServer !== null).length;
  m.trades = trades;
  mt4Changed();
  await detectMt4ForSymbol();
  refresh();
  renderTerminal(true);
  save(true);
  const added = trades.filter((t) => t.closeServer !== null).length - closedBefore;
  if (!quiet) toast(`${m.account ? 'MT5' : 'MT4'} の履歴を更新しました（${trades.length} 件${added > 0 ? `。決済 +${added} 件` : ''}）`);
}

/** 「MT4 から自動で読み込む」 */
async function startMt4Auto() {
  // MT5 の口座のプロジェクトを、MT4（TitanFX）の履歴に差し替えない
  if (state.mt4?.account) return;
  const r = await fetchHistory(0);
  if (!r?.found || !r.text) {
    toast(`まだ履歴のファイルがありません。T580 の MT4 で R_ExportBarsHistory を動かすと、すぐに届きます（${r?.file ?? 'fx_practice_history.csv'}）`);
    return;
  }
  state.mt4 = { fileName: 'MT4 から自動', trades: [], offsetHours: 0, matched: 0, checked: 0, bySymbol: {}, auto: true, month: state.mt4?.month };
  historyMtime = 0;
  await pollHistory(true);
  state.terminalTab = 'mt4';
  toast(`MT4 の履歴を読み込みました（${state.mt4?.trades.length ?? 0} 件）。これからは MT4 が書き出すたびに自動で更新します`);
  refresh();
  renderTerminal(true);
}

// ---------------- MT5 の口座（Funded7 などのプロップ） ----------------
// T580 の MT5 の EA（R_ExportHistoryMT5）が口座ごとのファイルに書く。プロジェクトは自分の口座のファイルだけを読む
// （MT4 = TitanFX の履歴・札とは混ざらない）。チャートの価格は TitanFX のまま。

/** 最後に届いた口座（残高・有効証拠金） */
let propAccount: Mt5Account | null = null;
let propError = '';
let propHtml = '';

async function mt5AccountList(): Promise<Mt5Account[]> {
  try {
    const res = await fetch('/api/mt5/accounts', { cache: 'no-store' });
    return res.ok && res.headers.get('content-type')?.includes('json') ? await res.json() : [];
  } catch {
    return [];
  }
}

const mt5Label = (a: Mt5Account) => (/funded7|fundedseven/i.test(`${a.company} ${a.server}`) ? 'Funded7' : a.company.split(' ')[0] || 'MT5');

/** このプロジェクトの口座を MT5 にする（新しい検証から） */
function setMt5Account(a: Mt5Account, initial: number, since: number) {
  const same = state.mt4?.account === a.login;
  state.mt4 = { fileName: 'MT5 から自動', trades: same ? state.mt4!.trades : [], offsetHours: 0, matched: 0, checked: 0, bySymbol: {}, auto: true, account: a.login, label: same ? state.mt4!.label : mt5Label(a) };
  if (!same || !state.prop) state.prop = { initial, daily: 5, total: 10, target: 8, idleDays: 30, since };
  propAccount = a;
  propError = '';
  historyMtime = 0;
  mt4Changed();
}

function renderProp() {
  const bar = $('#prop-bar');
  const m = state.mt4;
  const on = !!m?.account && !!state.prop;
  bar.hidden = !on;
  document.querySelector('#terminal-tabs [data-tab="mt4"]')!.textContent = m?.account ? 'MT5 履歴' : 'MT4 履歴';
  if (!on) return;
  const now = Date.now();
  const times = m.trades.flatMap((t) => [t.openServer, ...(t.closeServer === null ? [] : [t.closeServer])]).map((t) => serverToUtc(t, rule));
  const server = now + serverOffsetMinutes(rule, now) * 60_000;
  const off = propAccount ? Math.round((propAccount.serverTime - propAccount.gmt) / 60_000) : null;
  const want = propAccount ? serverOffsetMinutes(rule, propAccount.gmt) : null;
  const error = propError || (off !== null && want !== null && Math.abs(off - want) > 5 ? `MT5 のサーバー時刻（GMT+${off / 60}）が FP の決まり（GMT+${want / 60}）と違います。取引の時刻がずれます` : '');
  const html = renderPropBar({
    label: m.label ?? 'MT5',
    login: m.account!,
    rules: state.prop!,
    account: propAccount,
    lastTrade: times.length ? Math.max(...times) : null,
    trades: m.trades,
    now,
    serverDay: server - (server % 86_400_000),
    error,
  });
  if (html === propHtml) return;
  propHtml = html;
  bar.innerHTML = html;
}

$('#prop-bar').addEventListener('click', (e) => {
  const r = state.prop;
  if (!r || !(e.target as HTMLElement).closest('#prop-set')) return;
  const set = (id: string, v: string | number) => ($<HTMLInputElement>(`#pd-${id}`).value = String(v));
  set('label', state.mt4?.label ?? '');
  set('initial', r.initial);
  set('daily', r.daily);
  set('total', r.total);
  set('target', r.target);
  set('idle', r.idleDays);
  // 日付の欄は日本時間
  set('since', new Date(r.since + 9 * 3_600_000).toISOString().slice(0, 10));
  $('#pd-error').textContent = '';
  $<HTMLDialogElement>('#prop-dialog').showModal();
});

$('#pd-ok').addEventListener('click', () => {
  const get = (id: string) => Number($<HTMLInputElement>(`#pd-${id}`).value || NaN);
  const since = Date.parse(`${$<HTMLInputElement>('#pd-since').value}T00:00:00+09:00`);
  const r = { initial: get('initial'), daily: get('daily'), total: get('total'), target: get('target'), idleDays: get('idle'), since };
  if (!Object.values(r).every(Number.isFinite) || r.initial <= 0 || r.daily <= 0 || r.total <= 0 || r.target < 0 || r.idleDays < 1)
    return void ($('#pd-error').textContent = '数字と日付を確かめてください');
  state.prop = r;
  if (state.mt4) state.mt4.label = $<HTMLInputElement>('#pd-label').value.trim() || 'MT5';
  $<HTMLDialogElement>('#prop-dialog').close();
  renderProp();
  renderTerminal(true);
  save(true);
});

start()
  .then(() => {
    renderProp();
    void pollBars();
    void pollHistory(true);
    // 新しい足は 1 分ごと（ライブの間は 15 秒ごと。開発サーバーが取り込む間隔と同じ）に見に行く
    let tick = 0;
    setInterval(() => {
      tick++;
      if (live || tick % 4 === 0) void pollBars();
      // MT4 の取引履歴も、ライブの間は 15 秒ごと（S/L・T/P を動かしたのが早く届くように）
      if (live || state.mt4?.account || tick % 4 === 0) void pollHistory(false);
      renderProp();
    }, 15_000);
    setInterval(() => void pollTick(), 1000);
  })
  .catch((e) => {
    console.error(e);
    statusEl.textContent = `エラー: ${e instanceof Error ? e.message : e}`;
  });
