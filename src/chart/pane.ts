// チャート 1 枚（画面を分けたときの 1 区画）。
// 時間足とインジケーターはチャートごと。リプレイの時刻・注文・図形はすべてのチャートで共通。

import { bridgeTouchToMouse } from './touchMouse';
import { CandlestickSeries, CrosshairMode, createChart, type CandlestickData, type IChartApi, type ISeriesApi, type Time } from 'lightweight-charts';
import { mergeBars, periodStartUtc, TIMEFRAMES, type Aggregated, type Bar, type Timeframe } from '../core/candles';
import { DrawingManager, hasRay, LINE_KINDS, LOCKED_NOTICE, lineDash, priceFields, rayOn, TEXT_SIZES, type LineKind } from './drawings';

const escAttr = (s: string) => s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!);
import { IndicatorLayer, type IndicatorConfig } from './indicators';
import type { ServerTimeRule } from '../core/time';
import { formatWallWithWeekday } from '../core/format';
import { TimeMapper } from './mapper';
import { TradeOverlay } from './trades';
import { HtfOverlay } from './htf';
import { RciZoneOverlay, rciZoneSpans, type RciZoneConfig } from './rciZone';

/** 時間足ごとに作った足（main.ts で作って全チャートで使い回す） */
export interface AggEntry {
  agg: Aggregated;
  times: number[];
  closes: Float64Array;
  chartTimes: Time[];
}

/** チャートが使う共通のデータ */
export interface CountdownStyle {
  right: number;
  top: number;
  size: number;
}

export const DEFAULT_COUNTDOWN: CountdownStyle = { right: 90, top: 30, size: 16 };

export interface PaneHost {
  agg(tf: Timeframe): AggEntry;
  dataVersion(): number;
  /** 最後に見えている 1 分足の添字 */
  cursor(): number;
  bid(): readonly Bar[];
  /** ライブ: MT4 から直接届いた、できかけの 1 分足（最後の足より後。無ければ null）。チャートに見せるだけで、約定には使わない */
  forming(): Bar | null;
  rule(): ServerTimeRule;
  toChart(b: Bar): CandlestickData;
  symbol(): string;
  digits(): number;
  /** このチャートをクリックした（操作の対象にする） */
  activate(pane: ChartPane): void;
  /** 左端まで表示した（前の月を読み込む） */
  nearLeftEdge(pane: ChartPane): void;
  /** 右の余白（足の本数）を三角のつまみで変えた */
  setRightOffset(bars: number): void;
  /** 表示の範囲が変わった（スクロール・拡大縮小）。ほかのチャートを合わせるのに使う */
  rangeChanged(pane: ChartPane): void;
  /** マウスがこのチャートに入った（このチャートの動きにほかを合わせる） */
  lead(pane: ChartPane): void;
  /** マウスがチャートの外へ出た（連動の元をやめる） */
  unlead(pane: ChartPane): void;
  /** マウスの真ん中のボタンで十字線を出す・消す */
  toggleCrosshair(): void;
  /** 十字線を出している間に、マウスが乗っているチャートで十字線が動いた（null は外へ出た） */
  crosshairMoved(pane: ChartPane, at: { t: number; price: number } | null): void;
  /** 十字線を出しているか */
  crosshairOn(): boolean;
  /** 1 pip の値幅（測るときに使う） */
  pip(): number;
  /** 図形の太さ・線の種類の欄を置いた場所（チャートの右端・上端からの距離。px）。動かしていなければ null */
  styleBarPos(): { right: number; top: number } | null;
  /** 図形の太さ・線の種類の欄を動かした（離したときに 1 回） */
  setStyleBarPos(pos: { right: number; top: number }): void;
  /** ライブの残り時間の場所（チャートの右端・上端からの距離。px）と文字の大きさ */
  countdownStyle(): CountdownStyle;
  /** 動かした・大きさを変えた（null で初めの場所と大きさに戻す） */
  setCountdownStyle(st: CountdownStyle | null): void;
  /** 図形の色を変えるときに並べる色（全部のプロジェクトで共通） */
  palette(): string[];
  setPalette(colors: string[]): void;
  /** RCI の 0 付近を背景で知らせる設定（全部のチャートで共通。src/chart/rciZone.ts） */
  rciZone(): RciZoneConfig;
}

/**
 * 1 枚のチャートに渡す足の本数の上限。何年分も読み込んだときに M1 などで重くならないように、
 * 今の足から古い方へこの本数だけ渡す（左端まで動かすと、さらに古い足を足す）
 */
const CHART_MAX_BARS = 30_000;
/** 1 本ずつ戻るのが止まってから、インジケーターを描くまでの時間 */
const IND_DEFER_MS = 120;
/** RCI の背景を一度に計算する足の数の上限（決めた時間足で。M15 なら約 2 か月） */
const ZONE_MAX_BARS = 6000;
const UP_COLOR = '#a5d6a7';
const DOWN_COLOR = '#de7a7a';

/** 十字線の時刻（チャートの時刻は表示の時刻帯の壁時計。曜日も付ける） */
function crosshairTime(sec: number): string {
  return formatWallWithWeekday(sec * 1000);
}

/** 足 1 本の幅（px）の初期値。ライブラリの初期値と同じ */
const DEFAULT_BAR_SPACING = 6;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** 昇順の配列で、v 以下の最後の位置 */
/** 重ねる長い時間足（M1 → M5、M5 → M15、M15・M30 → H1、H1 → H4、H4 → D1。D1 以上は無し） */
export function htfOf(tf: Timeframe): Timeframe | null {
  if (tf === 'M1') return 'M5';
  if (tf === 'M5') return 'M15';
  if (TIMEFRAMES[tf] < TIMEFRAMES.H1) return 'H1';
  if (tf === 'H1') return 'H4';
  if (tf === 'H4') return 'D1';
  return null;
}

export function lastLE(arr: readonly number[], v: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 過去の取引を見せるとき、取引の真ん中を画面の左から何割の所に置くか（2026-12-25 に 0.5 から変えた） */
const TRADE_AT = 0.7;
/** 長い取引（画面の幅の len 割）では、決済が画面の右端から切れない所まで左に寄せる（真ん中よりは左にしない） */
const tradeAt = (len: number) => Math.max(0.5, Math.min(TRADE_AT, 0.95 - len / 2));

export class ChartPane {
  readonly chart: IChartApi;
  readonly series: ISeriesApi<'Candlestick'>;
  readonly mapper = new TimeMapper();
  readonly overlay: TradeOverlay;
  readonly drawings: DrawingManager;
  readonly indicators: IndicatorLayer;
  /** 長い時間足の足を後ろに重ねる（キーを押している間だけ。src/chart/htf.ts） */
  private readonly htf: HtfOverlay;
  /** RCI の 0 付近の時間を背景で塗る（src/chart/rciZone.ts） */
  private readonly rciZone: RciZoneOverlay;
  /** 終わった足の RCI（時間足・データ・期間ごと） */
  private rciZoneCache: { key: string; arr: Float64Array } | null = null;
  private htfOn = false;
  private readonly legend: HTMLElement;
  /** ライブ: 今の足が終わるまでの残り時間（ドラッグで動かし、ホイールで大きさを変える） */
  private readonly countdown: HTMLElement;
  /** 図形を選んでいるときに右上に出す、線の太さと種類の欄 */
  private readonly styleBar: HTMLElement;
  private styleBarKey = '';
  /** MT4 の「チャートの右端をずらす」三角のつまみ */
  private readonly shiftHandle: HTMLElement;
  /** 最後に描いた今の足（凡例に出す） */
  private lastBar: Bar | null = null;
  private shown = { tf: '' as Timeframe | '', k: -1, version: -1, start: -1, extraT: null as number | null, cursor: -1 };
  /** 戻っている間に後回しにしたインジケーターの描き直し */
  private indTimer: ReturnType<typeof setTimeout> | null = null;
  private indPending: Parameters<IndicatorLayer['render']>[0] | null = null;
  /** 左端まで動かして足した、古い足の本数 */
  private extraBars = 0;
  /**
   * 今の足 1 本の幅。マウスホイールで変えた分は設定値に入らないので、表示の範囲が変わるたびに
   * 見えている本数から求め直す（＋・－ を続けて押しても 1 回ずつ効くように、ここで覚えておく）
   */
  private spacing = DEFAULT_BAR_SPACING;
  private hovering = false;

  constructor(
    readonly index: number,
    readonly el: HTMLElement,
    private readonly host: PaneHost,
    public tf: Timeframe,
    indicators: IndicatorConfig,
  ) {
    const box = document.createElement('div');
    box.className = 'pane-chart';
    this.legend = document.createElement('div');
    this.legend.className = 'legend';
    this.countdown = document.createElement('div');
    this.countdown.className = 'countdown';
    this.countdown.hidden = true;
    this.countdown.title = 'ドラッグで動かす・ホイールで大きさを変える・ダブルクリックで元に戻す';
    this.shiftHandle = document.createElement('div');
    this.shiftHandle.className = 'shift-handle';
    this.shiftHandle.title = 'ドラッグして右側の余白を変える';
    el.append(box, this.legend, this.shiftHandle, this.countdown);
    this.applyCountdownStyle();
    this.countdown.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = this.countdown.getBoundingClientRect();
      const [dx, dy] = [e.clientX - r.right, e.clientY - r.top];
      const move = (ev: MouseEvent) => {
        const p = el.getBoundingClientRect();
        const right = Math.max(0, Math.min(p.width - 40, p.right - (ev.clientX - dx)));
        const top = Math.max(0, Math.min(p.height - 20, ev.clientY - dy - p.top));
        this.countdown.style.right = `${right}px`;
        this.countdown.style.top = `${top}px`;
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        host.setCountdownStyle({ ...host.countdownStyle(), right: parseFloat(this.countdown.style.right), top: parseFloat(this.countdown.style.top) });
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    this.countdown.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cur = host.countdownStyle();
        const size = Math.max(10, Math.min(48, cur.size + (e.deltaY < 0 ? 1 : -1)));
        if (size !== cur.size) host.setCountdownStyle({ ...cur, size });
      },
      { passive: false },
    );
    this.countdown.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      host.setCountdownStyle(null);
    });

    this.chart = createChart(box, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: css('--fg') },
      // 背景のグリッドは出さない（見やすさのため）
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 12, shiftVisibleRangeOnNewBar: true },
      // 十字線はふだん出さない（MT4 と同じく、真ん中のボタンで出す）
      crosshair: { mode: CrosshairMode.Hidden },
      // ホイール・ピンチの拡大は自分でする（チャートの部品はマウスの位置を中心に拡大するが、TradingView のように右端を動かさない）
      handleScale: { mouseWheel: false, pinch: false },
      // 十字線の日時は MT4 と同じ「2026.10.08 05:00」。チャートの時刻は表示の時刻帯にずらした値なので UTC として読む
      localization: { locale: 'ja-JP', timeFormatter: (t: Time) => crosshairTime(t as number) },
    });
    // ローソク足の色: 陽線は淡い緑、陰線は淡い赤（2026-10-23 に指定された画面の色に合わせた）
    this.series = this.chart.addSeries(CandlestickSeries, {
      upColor: UP_COLOR,
      downColor: DOWN_COLOR,
      borderVisible: false,
      wickUpColor: UP_COLOR,
      wickDownColor: DOWN_COLOR,
    });
    // 縦の目盛りの上下の余白は TradingView くらいに狭く（初期値は上 20%・下 10% で、ローソク足が潰れて見えた）
    this.series.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
    this.htf = new HtfOverlay(this.mapper);
    this.series.attachPrimitive(this.htf);
    this.rciZone = new RciZoneOverlay(this.mapper);
    this.series.attachPrimitive(this.rciZone);
    // 注文の線のドラッグを図形より優先するため、先に登録する
    this.overlay = new TradeOverlay(box, this.mapper);
    this.series.attachPrimitive(this.overlay);
    this.drawings = new DrawingManager(box, this.mapper);
    // iPad の Safari は、チャートの上の押す・ドラッグを touch で送るので、マウスの合図に直して図形・注文の線に送る（touchMouse.ts）
    bridgeTouchToMouse(box);
    this.series.attachPrimitive(this.drawings);
    // 図形を選んでいる間だけ、右上（価格の目盛りの手前）に線の太さ（1〜4）と種類（実線・点線・破線）の欄を出す
    this.styleBar = document.createElement('div');
    this.styleBar.className = 'draw-style';
    this.styleBar.hidden = true;
    el.append(this.styleBar);
    // 欄を押しても、図形の選択が外れたりチャートが動いたりしないように。左端のつまみをつかむと欄を動かせる
    this.styleBar.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      // 価格を打つ欄は、ふつうにカーソルを置けるように
      const price = (e.target as HTMLElement).closest<HTMLInputElement>('.prices input');
      if (price === document.activeElement && price) return;
      e.preventDefault();
      if (price) {
        // 1 回のクリックで全部選ぶ（Safari の部品は、離したときに選んだのを外して、数字の途中に打ち込まれる）
        price.focus();
        price.select();
        return;
      }
      if (!(e.target as HTMLElement).closest('.grip')) return;
      const area = el.getBoundingClientRect();
      const start = this.styleBar.getBoundingClientRect();
      // つかんだ所から欄の右上までのずれ
      const dx = start.right - e.clientX;
      const dy = e.clientY - start.top;
      let pos = { right: area.right - start.right, top: start.top - area.top };
      const move = (m: MouseEvent) => {
        pos = { right: Math.round(area.right - (m.clientX + dx)), top: Math.round(m.clientY - dy - area.top) };
        this.placeStyleBar(pos);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        host.setStyleBarPos(pos);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    this.styleBar.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
      const d = this.drawings.selected();
      if (!b || !d) return;
      // 太さ・線の種類・色・ロックは、⌘ + クリックで選んだ図形すべてに当てる（ほかは最後に選んだ図形だけ）
      const all = this.drawings.selectedAll();
      if (b.dataset.w) {
        const w = Number(b.dataset.w);
        for (const x of all) {
          x.width = w;
          // テキストは丸 4 つが文字の大きさの段階（4 隅で変えた大きさより優先）
          if (x.kind === 'text') x.fontSize = TEXT_SIZES[w - 1];
        }
      }
      if (b.dataset.s) for (const x of all) x.style = b.dataset.s as LineKind;
      if (b.dataset.ray) d.ray = !rayOn(d);
      if (b.dataset.lock) {
        const on = !d.locked;
        for (const x of all) x.locked = on;
      }
      if (b.dataset.alert) d.alert = !d.alert;
      if (b.dataset.callout) {
        // ふつうの文字に戻すときは、今の見た目の位置に置く（吹き出しの本体はしっぽの先からの距離で持っているため）
        if (d.callout) this.drawings.syncTextPoint(d);
        d.callout = !d.callout;
        if (d.callout) this.drawings.ensureTail(d);
      }
      if (b.dataset.c !== undefined) {
        // 空なら描いた時間足の色に戻す
        for (const x of all)
          if (b.dataset.c) x.custom = b.dataset.c;
          else delete x.custom;
      }
      if (b.dataset.add) {
        // 「＋」: 色を選んで登録し、この図形にも当てる
        const input = this.styleBar.querySelector<HTMLInputElement>('input[type=color]')!;
        input.value = d.custom ?? this.drawings.colorOf(d);
        input.onchange = () => {
          const c = input.value.toLowerCase();
          const list = this.host.palette();
          if (!list.includes(c)) this.host.setPalette([...list, c]);
          for (const x of all) x.custom = c;
          this.styleBarKey = '';
          this.drawings.onChange();
          this.drawings.refresh();
        };
        input.click();
        return;
      }
      this.drawings.onChange();
      this.drawings.refresh();
    });
    // 登録した色を右クリックすると、一覧から消す
    this.styleBar.addEventListener('contextmenu', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-c]');
      e.preventDefault();
      if (!b?.dataset.c) return;
      this.host.setPalette(this.host.palette().filter((c) => c !== b.dataset.c));
      this.styleBarKey = '';
      this.renderStyleBar();
    });
    // 価格の欄: Enter・Tab で決定、Esc か欄の外を押すとやめる（元の値に戻す）
    this.styleBar.addEventListener('keydown', (e) => {
      const input = (e.target as HTMLElement).closest<HTMLInputElement>('.prices input');
      if (!input) return;
      // ショートカット（Space で再生など）に渡さない
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      const d = this.drawings.selected();
      // ロック中も欄にカーソルは入る（入らないと、打った数字がショートカットになる）。打とうとしたら知らせる
      if (d?.locked && !e.metaKey && (e.key.length === 1 || e.key === 'Backspace')) return this.drawings.onNotice(LOCKED_NOTICE);
      if (e.key === 'Escape') {
        e.preventDefault();
        input.blur();
      } else if (d && (e.key === 'Enter' || e.key === 'Tab')) {
        if (!this.drawings.setPriceText(d, Number(input.dataset.k), input.value)) {
          e.preventDefault();
          input.select();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        }
      }
    });
    this.styleBar.addEventListener('focusin', (e) => (e.target as HTMLElement).closest<HTMLInputElement>('.prices input')?.select());
    this.styleBar.addEventListener('focusout', () => setTimeout(() => this.syncPriceInputs()));
    this.drawings.onRefresh = () => this.renderStyleBar();
    this.indicators = new IndicatorLayer(this.chart);
    this.indicators.setConfig(indicators);
    this.setupRciAlerts();

    el.addEventListener('mousedown', () => host.activate(this), true);
    el.addEventListener('mouseenter', () => host.lead(this));
    // チャートの外へ出たら、連動の元にしない（ターミナルの行のダブルクリックなどで全部のチャートを動かしたとき、
    // 最後にマウスが乗っていたチャートの動きにほかが合わせ直されて、M1 が取引の所から外れた。2026-12-04）。
    // ドラッグしたまま外へ出たときは、離すまで元のまま
    el.addEventListener('mouseleave', (e) => {
      if (!e.buttons) return host.unlead(this);
      const up = (ev: MouseEvent) => {
        window.removeEventListener('mouseup', up, true);
        if (!el.contains(ev.target as Node)) host.unlead(this);
      };
      window.addEventListener('mouseup', up, true);
    });
    // 真ん中のボタン（ホイールを押す）をクリックすると十字線を出す・消す（MT4 と同じ。ブラウザの自動スクロールは止める）。
    // 十字線を出している間は、左ボタンでドラッグすると押した所から今のマウスの所までを測る（MT4 と同じ。本数 / pips / 価格）。
    // そのドラッグではチャートを動かさない。離すと測った線も十字線も消える（MT4 と同じ）
    this.measureEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.measureEl.classList.add('measure');
    box.append(this.measureEl);
    el.addEventListener(
      'mousedown',
      (e) => {
        // テキストを打つ欄の中は、欄に任せる
        if ((e.target as Element | null)?.closest?.('.draw-text-edit')) return;
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          host.toggleCrosshair();
          return;
        }
        if (e.button !== 0 || !host.crosshairOn() || this.drawings.tool) return;
        const p = this.pointAt(e);
        if (!p) return;
        e.preventDefault();
        e.stopPropagation();
        this.measureFrom = p;
        this.drawMeasure(p);
      },
      true,
    );
    window.addEventListener('mousemove', (e) => {
      if (!this.measureFrom) return;
      const p = this.pointAt(e);
      if (p) this.drawMeasure(p);
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button !== 0 || !this.measureFrom) return;
      this.measureFrom = null;
      this.measureEl.innerHTML = '';
      // 測り終えたら十字線も消す（MT4 と同じ）
      if (host.crosshairOn()) host.toggleCrosshair();
    });
    el.addEventListener('auxclick', (e) => e.button === 1 && e.preventDefault());
    // ホイール（縦）とトラックパッドのピンチ（ctrl 付きのホイールとして届く）で拡大・縮小。右端（最新の足の側）は動かさない。
    // 横のスクロール（トラックパッドの左右）はチャートの部品に任せる（時間を動かす）
    el.addEventListener(
      'wheel',
      (e) => {
        // 残り時間の上のホイールは、その大きさを変える（チャートは拡大・縮小しない）
        if (this.countdown.contains(e.target as Node)) return;
        const vertical = Math.abs(e.deltaY) > Math.abs(e.deltaX);
        if (!e.ctrlKey && !vertical) return;
        e.preventDefault();
        e.stopPropagation();
        const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        // ピンチは細かく届くので強めに。ホイール 1 目盛り（約 100）で 2 割ほど
        this.zoom(Math.exp(-px * (e.ctrlKey ? 0.01 : 0.002)));
      },
      { capture: true, passive: false },
    );
    let edgeCheck = 0;
    let zoneFrame = 0;
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      // 左端に来たかは次のフレームで、その時の範囲で見る（描き直した直後は、古い時間足の位置のまま一瞬だけ
      // 遠い過去を指すことがあり、それに反応すると要らない足やデータを読み込んで重くなる）
      if (r && r.from < 30 && !edgeCheck) {
        edgeCheck = requestAnimationFrame(() => {
          edgeCheck = 0;
          const now = this.chart.timeScale().getVisibleLogicalRange();
          if (!now || now.from >= 30) return;
          // 省いていた古い足があれば足す。無ければ前の月を読み込む
          if (this.shown.start > 0) {
            this.extraBars += CHART_MAX_BARS;
            this.render(true, true);
          } else host.nearLeftEdge(this);
        });
      }
      this.placeShiftHandle();
      const w = this.chart.timeScale().width();
      if (r && r.to > r.from && w > 0) this.spacing = w / (r.to - r.from);
      host.rangeChanged(this);
      // 動かして見えた所の RCI の背景（1 コマに 1 回）
      if (!zoneFrame) zoneFrame = requestAnimationFrame(() => {
        zoneFrame = 0;
        this.updateRciZone();
      });
    });
    this.shiftHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const ts = this.chart.timeScale();
      const move = (ev: MouseEvent) => {
        const x = Math.max(40, Math.min(ts.width(), ev.clientX - box.getBoundingClientRect().left));
        host.setRightOffset(Math.round((ts.width() - x) / ts.options().barSpacing));
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    this.chart.subscribeCrosshairMove((p) => {
      const d = p.seriesData.get(this.series) as CandlestickData | undefined;
      this.hovering = !!(p.time && d);
      this.renderLegend(this.hovering && d ? d : null);
      // 足の無い所（最後の足より右）では、時間足の長さで延ばした時刻を時間の目盛りに出す
      // （リプレイ中は今の時刻より先の足もデータにはあるが、チャートに渡しているのは今の足まで）
      const future = this.host.crosshairOn() && !p.time && p.logical !== undefined && p.logical > this.shown.k - this.shown.start;
      this.drawings.setFutureCrosshair(future ? this.mapper.toTime(Math.round(p.logical!)) : null);
      // 十字線を出している間は、マウスが乗っているチャートの十字線をほかのチャートにも出す（同じ時刻の足・同じ価格。2026-12-04）
      if (this.mouseInside && this.host.crosshairOn()) {
        const price = p.point ? this.series.coordinateToPrice(p.point.y) : null;
        this.host.crosshairMoved(this, p.point && p.logical !== undefined && price !== null ? { t: this.mapper.toTime(p.logical), price } : null);
      }
    });
    el.addEventListener('mouseenter', () => (this.mouseInside = true));
    el.addEventListener('mouseleave', () => {
      this.mouseInside = false;
      this.host.crosshairMoved(this, null);
    });
  }

  /** 残り時間の場所と大きさ（全部のチャートで共通の設定）を当てる */
  applyCountdownStyle() {
    const st = this.host.countdownStyle();
    this.countdown.style.right = `${st.right}px`;
    this.countdown.style.top = `${st.top}px`;
    this.countdown.style.fontSize = `${st.size}px`;
  }

  /** ライブ: 今の足が終わるまでの残り時間を出す（now は今の時刻。null なら消す） */
  setCountdown(now: number | null) {
    const f = now === null ? null : this.host.forming();
    if (!f) {
      this.countdown.hidden = true;
      return;
    }
    const rule = this.host.rule();
    // 値動きが静かで新しい分の価格がまだ来ていなくても、今の時刻の足で数える
    const start = periodStartUtc(Math.max(f.t, now!), this.tf, rule);
    // 次の足の始まり（W1・MN・夏時間の変わる日の D1 も、1.5 本分先の足の始まりで求める）
    const end = periodStartUtc(start + TIMEFRAMES[this.tf] * 90_000, this.tf, rule);
    const s = Math.max(0, Math.ceil((end - now!) / 1000));
    const [d, h, m, sec] = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60];
    // 上に銘柄と時間足（どのチャートの残り時間か分かるように。2026-12-02）
    const head = `${this.host.symbol().toUpperCase()} ${this.tf}`;
    const rest = d ? `残り ${d} 日 ${h} 時間` : h ? `残り ${h} 時間 ${m} 分` : `残り ${m} 分 ${String(sec).padStart(2, '0')} 秒`;
    if (this.countdown.dataset.head !== head) {
      this.countdown.dataset.head = head;
      this.countdown.innerHTML = '<div class="cd-head"></div><div class="cd-rest"></div>';
      this.countdown.querySelector('.cd-head')!.textContent = head;
    }
    this.countdown.querySelector('.cd-rest')!.textContent = rest;
    this.countdown.hidden = false;
  }

  setDigits(digits: number) {
    this.series.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
    this.drawings.digits = digits;
  }

  /** 今の時刻までの足を表示する。reset なら全部描き直す（keepView なら見えている範囲を保つ） */
  render(reset = false, keepView = false) {
    if (this.el.hidden) return;
    // 描き直す前の見え方（右端の時刻と足の幅）。足を渡し直したあと、これに戻す
    const before = this.shown.k >= 0 ? this.viewState() : null;
    const { agg, times, closes, chartTimes } = this.host.agg(this.tf);
    const bar = (j: number) => this.host.toChart(agg.bars[j]);
    const cursor = this.host.cursor();
    const version = this.host.dataVersion();
    this.mapper.times = times;
    this.mapper.size = TIMEFRAMES[this.tf] * 60_000;
    this.drawings.tf = this.tf;
    this.drawings.pip = this.host.pip();
    const k = lastLE(agg.starts, cursor);
    const cur = mergeBars(this.host.bid(), agg.starts[k], cursor, agg.bars[k].t);
    // ライブのできかけの足: 今の足と同じ区切りなら今の足に含め、次の区切りなら 1 本足す
    const f = cursor === this.host.bid().length - 1 ? this.host.forming() : null;
    let extra: CandlestickData | null = null;
    if (f) {
      const t = periodStartUtc(f.t, this.tf, this.host.rule());
      if (t === cur.t) {
        cur.h = Math.max(cur.h, f.h);
        cur.l = Math.min(cur.l, f.l);
        cur.c = f.c;
      } else if (t > cur.t) extra = this.host.toChart({ ...f, t });
    }
    const partial = this.host.toChart(cur);
    this.lastBar = extra ? f : cur;
    const extraT = extra ? (extra.time as number) : null;
    if (this.shown.tf !== this.tf || this.shown.version !== version) this.extraBars = 0;
    // 渡すのは今の足から古い方へ CHART_MAX_BARS 本（＋左へ動かして足した分）まで。再生中は始まりを動かさない
    let start = Math.max(0, k - CHART_MAX_BARS - this.extraBars);
    // 足した 1 本があるときは、その前の足を update で変えられない（部品は最後の足しか変えられない）ので、足や今の時刻が変わったら渡し直す
    const sameData = !reset && this.shown.tf === this.tf && this.shown.version === version && this.shown.extraT === null && extraT === null;
    const same =
      !reset && this.shown.tf === this.tf && this.shown.version === version && k >= this.shown.k && this.shown.extraT === extraT && (extraT === null || (k === this.shown.k && cursor === this.shown.cursor));
    // 戻るとき（1 本・1 分戻る）は、後ろの足を外して今の足を描き直すだけにする（全部渡し直すと M1 では 1 回 0.1 秒かかり、続けて戻るとカクカクした）
    const back = sameData && k < this.shown.k && this.shown.start >= 0 && this.shown.start <= k;
    // 再生中は始まりを動かさないが、渡した足が上限より 5000 本以上多くなったら動かす（足が増え続けて、再生がだんだん重くなった。2026-12-04）
    const keepStart = this.shown.start >= 0 && start !== this.shown.start && this.shown.start <= k && k - this.shown.start <= CHART_MAX_BARS + this.extraBars + 5000;
    if ((same || back) && keepStart) start = this.shown.start;
    this.mapper.offset = start;
    if (back) {
      this.series.pop(this.shown.k - k + 1);
      this.series.update(partial);
      if (before) this.restoreView(before, k - start);
    } else if (!same || start !== this.shown.start) {
      const keep = before && (keepView || (same && start !== this.shown.start));
      const list: CandlestickData[] = [];
      for (let j = start; j < k; j++) list.push(bar(j));
      list.push(partial);
      if (extra) list.push(extra);
      this.series.setData(list);
      if (keep) this.restoreView(before, k - start);
    } else if (extra) this.series.update(extra);
    else {
      for (let j = this.shown.k; j < k; j++) this.series.update(bar(j));
      this.series.update(partial);
    }
    const sameBar = !reset && k === this.shown.k && this.shown.tf === this.tf;
    this.shown = { tf: this.tf, k, version, start, extraT, cursor };
    const indInput = {
      key: `${this.tf}:${version}`,
      closes,
      times: chartTimes,
      k,
      partialClose: partial.close,
      offset: start,
      bars: agg.bars,
      partialHigh: cur.h,
      partialLow: cur.l,
      point: 10 ** -this.host.digits(),
    };
    // 1 本ずつ戻っている間は、インジケーターを後回しにする（線を全部渡し直すのに 0.04 秒かかり、押しっぱなしで戻るとカクカクした）。
    // 止まって IND_DEFER_MS たったら描く。その間の線は戻る前の位置のまま（もう見た足の値なので、先の値が見えるわけではない）。
    // 同じ足の描き直し（戻った直後の refresh）も後回しのまま。それ以外（進む・時間足を変える・スクショ）はすぐ描く
    if (back || (this.indTimer !== null && sameBar)) {
      this.indPending = indInput;
      if (this.indTimer !== null) clearTimeout(this.indTimer);
      this.indTimer = setTimeout(() => {
        this.indTimer = null;
        const p = this.indPending;
        this.indPending = null;
        if (p) this.indicators.render(p);
      }, IND_DEFER_MS);
    } else {
      if (this.indTimer !== null) clearTimeout(this.indTimer);
      this.indTimer = null;
      this.indPending = null;
      this.indicators.render(indInput);
    }
    this.drawings.refresh();
    this.updateHtf();
    this.updateRciZone();
    if (!this.hovering) this.renderLegend(null);
  }

  /** 長い時間足の足を重ねる・やめる（htfOf の時間足。D1 以上には重ねない） */
  setHtf(on: boolean) {
    this.htfOn = on;
    this.updateHtf();
  }

  /** 決めた時間足の RCI が 0 付近にある時間を塗る（今の時刻まで） */
  updateRciZone() {
    const cfg = this.host.rciZone();
    if (!cfg.enabled || this.el.hidden || !(cfg.tf in TIMEFRAMES)) return this.rciZone.set([]);
    const tf = cfg.tf as Timeframe;
    const { agg, times, closes } = this.host.agg(tf);
    const cursor = this.host.cursor();
    const k = lastLE(agg.starts, cursor);
    if (k < 0) return this.rciZone.set([]);
    const key = `${tf}:${this.host.dataVersion()}:${cfg.period}:${closes.length}`;
    if (this.rciZoneCache?.key !== key) this.rciZoneCache = { key, arr: new Float64Array(closes.length).fill(NaN) };
    const bid = this.host.bid();
    const now = bid[cursor].t + 60_000;
    // 画面に見えている所だけ計算する（左右 1 本ずつ広げる。長い時間足で何か月も見えているときは右端から ZONE_MAX_BARS 本まで）
    let start = k - 800;
    let end = k;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (r) {
      end = Math.min(k, lastLE(times, this.mapper.toTime(r.to)) + 1);
      start = Math.max(lastLE(times, this.mapper.toTime(r.from)) - 1, end - ZONE_MAX_BARS);
    }
    this.rciZone.set(rciZoneSpans(times, closes, k, bid[cursor].c, now, TIMEFRAMES[tf] * 60_000, cfg, this.rciZoneCache.arr, start, end));
  }

  private updateHtf() {
    const tf = htfOf(this.tf);
    if (!this.htfOn || this.el.hidden || !tf) return this.htf.clear();
    const { agg } = this.host.agg(tf);
    const cursor = this.host.cursor();
    const k = lastLE(agg.starts, cursor);
    if (k < 0) return this.htf.clear();
    // 今の足は今の時刻までの 1 分足だけで作る。ライブのできかけの足が同じ区切りなら含める
    const cur = mergeBars(this.host.bid(), agg.starts[k], cursor, agg.bars[k].t);
    const f = cursor === this.host.bid().length - 1 ? this.host.forming() : null;
    if (f && periodStartUtc(f.t, tf, this.host.rule()) === cur.t) {
      cur.h = Math.max(cur.h, f.h);
      cur.l = Math.min(cur.l, f.l);
      cur.c = f.c;
    }
    this.htf.set(agg.bars, k, cur, TIMEFRAMES[tf] * 60_000);
  }

  private renderLegend(bar: { open: number; high: number; low: number; close: number } | null) {
    if (this.el.hidden) return;
    let b = bar;
    // 今の足（ライブのできかけの足も含めて、最後に描いたもの）
    if (!b && this.lastBar) b = { open: this.lastBar.o, high: this.lastBar.h, low: this.lastBar.l, close: this.lastBar.c };
    if (!b) return;
    const f = (p: number) => p.toFixed(this.host.digits());
    this.legend.innerHTML = `<b>${this.host.symbol().toUpperCase()},${this.tf}</b>　${f(b.open)} ${f(b.high)} ${f(b.low)} <b>${f(b.close)}</b>`;
  }

  /**
   * 連動の目印の時刻: 画面の右端の足の「終わり」の時刻（次の足の始まり）。
   * 時間足が違っても、この時刻をそろえれば同じ場面を見られる。
   * - 始まりの時刻でそろえると、H1 の 10:00 の足（〜11:00）から M5 に変えたとき 10:00 の足までしか出ず、右端が 1 時間分ずれる
   * - 右の余白（三角のつまみ）の位置でそろえると、過去を見ているときは余白の所にも足が並んでいるので、
   *   余白が広いほど、長い時間足に変えたときに画面の右端が先へ延びる（余白 145 本で M1 → M5 なら約 10 時間）
   */
  anchorTime(): number | null {
    const ts = this.chart.timeScale();
    const r = ts.getVisibleLogicalRange();
    return r ? this.mapper.toTime(r.to + 1) : null;
  }

  /** 最新の足の右から画面の右端までの空き（足の本数。最新の足が画面の右端より先にあればマイナス） */
  scrollPos(): number {
    return this.chart.timeScale().scrollPosition();
  }

  /** 最新の足の右に pos 本分の空きを置く（拡大率はそのまま） */
  setScrollPos(pos: number) {
    const ts = this.chart.timeScale();
    if (Math.abs(ts.scrollPosition() - pos) < 0.01) return;
    ts.scrollToPosition(pos, false);
  }

  /** 目印の時刻が画面の右端に来るように動かす（表示する本数＝拡大率はそのまま） */
  alignTo(time: number) {
    const ts = this.chart.timeScale();
    const r = ts.getVisibleLogicalRange();
    if (!r) return;
    const to = this.mapper.toLogical(time) - 1;
    if (Math.abs(to - r.to) < 0.01) return;
    ts.setVisibleLogicalRange({ from: to - (r.to - r.from), to });
  }

  /** 時刻 from（UTC）の足までチャートに渡す（渡しているのは今の足から CHART_MAX_BARS 本までなので、それより前の取引を見せるとき） */
  private includeTime(from: number) {
    const { times } = this.host.agg(this.tf);
    const i = Math.max(0, lastLE(times, from) - 200);
    if (i >= this.mapper.offset) return;
    this.extraBars += this.mapper.offset - i;
    this.render(true, true);
  }

  /**
   * from〜to（UTC）が画面の左から 7 割の所（TRADE_AT。それまでの流れを広く見せる）に来るように表示を動かす。拡大率はそのまま
   * （取引の期間が画面に収まらないときだけ、収まるまで縮小する）
   */
  showTimeRange(from: number, to: number) {
    this.includeTime(from);
    const ts = this.chart.timeScale();
    const a = this.mapper.toLogical(from);
    const b = this.mapper.toLogical(to);
    const r = ts.getVisibleLogicalRange();
    const width = Math.max(r ? r.to - r.from : 0, (b - a) * 1.2 + 10);
    const left = (a + b) / 2 - width * tradeAt((b - a) / width);
    ts.setVisibleLogicalRange({ from: left, to: left + width });
  }

  /**
   * from〜to（UTC）が画面の 6 割くらいに収まる拡大率にして、真ん中に置く（スクショ）。
   * past なら showTimeRange と同じく右寄りに置く（取引を見ている間に時間足を変えたとき）。
   * 「標準」の幅より太くはしない（長い時間足で取引が数本しか無いときは、標準の幅で前後の流れも写す）。足の幅は 1px まで
   */
  fitTimeRange(from: number, to: number, past = false) {
    this.includeTime(from);
    const ts = this.chart.timeScale();
    const w = ts.width();
    if (w <= 0) return;
    const a = Math.floor(this.mapper.toLogical(from));
    const b = Math.floor(this.mapper.toLogical(to)) + 1;
    const bars = Math.min(w, Math.max(w / DEFAULT_BAR_SPACING, (b - a) / 0.6));
    // 取引が最新の足の近くなら、右端は「最新の足 + 右の余白」まで（真ん中に置くと右が空になるため）
    const { agg } = this.host.agg(this.tf);
    const last = lastLE(agg.starts, this.host.cursor()) - this.mapper.offset;
    const right = Math.min((a + b) / 2 + bars * (1 - (past ? tradeAt((b - a) / bars) : 0.5)), last + ts.options().rightOffset);
    ts.setVisibleLogicalRange({ from: right - bars, to: right });
    this.spacing = w / bars;
    // restoreView で決めた見え方は使わない（この位置が後から戻されないように）
    this.pendingView = null;
  }

  /** 最新の足が右端（右の余白の手前）に来るようにする。動かす途中で止まらないよう、動きは付けない */
  scrollToNow() {
    const ts = this.chart.timeScale();
    ts.scrollToPosition(ts.options().rightOffset, false);
  }

  /** RCI の欄の何も無い所の右クリック（その所の値と、その段に出している線） */
  onRciContext: (e: MouseEvent, v: number, lines: { period: number }[]) => void = () => {};
  /** RCI のアラートの線を動かした（done は離したとき）・右クリックで消した */
  onRciMove: (id: string, v: number, done: boolean) => void = () => {};
  onRciDelete: (id: string) => void = () => {};

  /** マウスの所の RCI の段 */
  private rciAtMouse(e: MouseEvent) {
    for (const ov of this.indicators.rciOverlays) {
      const el = ov.series?.getPane().getHTMLElement();
      const r = el?.getBoundingClientRect();
      if (!r || e.clientY < r.top || e.clientY > r.bottom) continue;
      const x = e.clientX - this.el.getBoundingClientRect().left;
      if (x < 0 || x > this.chart.timeScale().width()) return null;
      const v = ov.series!.coordinateToPrice(e.clientY - r.top);
      return v === null ? null : { ov, v: v as number, top: r.top, hit: ov.hit(x, e.clientY - r.top) };
    }
    return null;
  }

  private setupRciAlerts() {
    this.el.addEventListener(
      'contextmenu',
      (e) => {
        const m = this.rciAtMouse(e);
        if (!m) return;
        e.preventDefault();
        e.stopPropagation();
        this.host.activate(this);
        if (m.hit) this.onRciDelete(m.hit.id);
        else this.onRciContext(e, m.v, m.ov.lines);
      },
      true,
    );
    // つかんで動かしている間は、チャートの部品に渡さない（横へ動いてしまうため）
    const grab = (e: MouseEvent) => {
      const m = e.button === 0 ? this.rciAtMouse(e) : null;
      if (!m?.hit) return false;
      e.preventDefault();
      e.stopPropagation();
      return m;
    };
    this.el.addEventListener('pointerdown', (e) => void grab(e), true);
    this.el.addEventListener(
      'mousedown',
      (e) => {
        const m = grab(e);
        if (!m) return;
        const id = m.hit!.id;
        let moved = false;
        const at = (ev: MouseEvent) => m.ov.series?.coordinateToPrice(ev.clientY - m.top) ?? null;
        const move = (ev: MouseEvent) => {
          const v = at(ev);
          if (!moved && Math.abs(ev.clientY - e.clientY) < 3) return;
          moved = true;
          if (v !== null) this.onRciMove(id, v, false);
        };
        const up = (ev: MouseEvent) => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          const v = at(ev);
          if (moved && v !== null) this.onRciMove(id, v, true);
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      },
      true,
    );
    this.el.addEventListener('mousemove', (e) => {
      const over = !e.buttons && !!this.rciAtMouse(e)?.hit;
      if (over) this.el.style.cursor = 'ns-resize';
      else if (this.rciCursor) this.el.style.cursor = '';
      this.rciCursor = over;
    });
  }
  private rciCursor = false;

  /** ローソク足の欄に見えている価格の幅（上端 − 下端）。描く前は null */
  visiblePriceSpan(): number | null {
    const h = this.chart.panes()[0]?.getHeight() ?? 0;
    const top = this.series.coordinateToPrice(0);
    const bottom = this.series.coordinateToPrice(h);
    return h > 0 && top !== null && bottom !== null ? Math.abs(top - bottom) : null;
  }

  /**
   * 最新の足（今の時刻）が画面に見えているか。右の余白の所まで来ていなくても、見えていれば最新を見ているとみなす
   * （余白が画面の幅より広いと、チャートは余白の所まで動かせないため）
   */
  isAtNow(): boolean {
    const ts = this.chart.timeScale();
    return ts.scrollPosition() >= Math.min(ts.options().rightOffset, 1) - 1;
  }

  /**
   * time（UTC。anchorTime と同じ、画面の右端の足の終わりの時刻）が右端に来るように全部描き直す（null なら最新の足）。
   * 時間足を変えたときに使う。遠い過去を見ていたら、そこまでの足をチャートに渡す。
   * 足の幅（拡大率）は変えない（描き直した直後は前の時間足の位置のままなので、新しい時間足の足の数を超えていると
   * チャートが範囲を縮めてしまう。その幅を使うと勝手に拡大される）
   */
  renderAt(time: number | null, spacing = this.chart.timeScale().options().barSpacing) {
    this.render(true);
    const { agg, times } = this.host.agg(this.tf);
    const k = lastLE(agg.starts, this.host.cursor());
    if (time !== null) {
      const need = k - lastLE(times, time) + 500 - CHART_MAX_BARS;
      if (need > 0) {
        this.extraBars = need;
        this.render(true);
      }
    }
    this.restoreView({ anchor: time, spacing }, k - this.mapper.offset);
  }

  /** restoreView で決めて、チャートにまだ反映されていない見え方（チャートは位置の変更を次のフレームで反映する） */
  private pendingView: { anchor: number | null; spacing: number } | null = null;

  /** 右端の時刻（最新の足を見ていれば null）。描き直した直後でも、決めた位置を返す */
  currentAnchor(): number | null {
    return this.viewState().anchor;
  }

  /** 今の見え方: 右端の時刻（最新の足を見ていれば null）と足の幅 */
  viewState(): { anchor: number | null; spacing: number } {
    if (this.pendingView) return this.pendingView;
    return { anchor: this.isAtNow() ? null : this.anchorTime(), spacing: this.chart.timeScale().options().barSpacing };
  }

  /**
   * 足の幅を戻し、右端の位置は「最新の足（last 番目）から何本分か」で決める
   * （見えている時刻の範囲や本数で戻すと、描き直した直後の一瞬の範囲に引きずられて勝手に拡大されたり、1 本分ずつずれたりする）
   */
  private restoreView(v: { anchor: number | null; spacing: number }, last: number) {
    const ts = this.chart.timeScale();
    ts.applyOptions({ barSpacing: v.spacing });
    // 右端の時刻（足の終わり）の直前を含む足を画面の右端に置く（長い時間足に変えたときも、その足が欠けないように）。
    // 最新の足が右の余白より左に来るほど先なら、最新の足を見ているのと同じにする
    const ro = ts.options().rightOffset;
    const edge = v.anchor === null ? Infinity : Math.ceil(this.mapper.toLogical(v.anchor) - 1 - 1e-6);
    ts.scrollToPosition(Math.min(edge - last, ro), false);
    this.spacing = v.spacing;
    this.pendingView = v;
    requestAnimationFrame(() => requestAnimationFrame(() => (this.pendingView = null)));
  }

  /** 右の余白（足の本数）。最新の足が見えている位置に戻す */
  setRightOffset(bars: number) {
    this.chart.timeScale().applyOptions({ rightOffset: bars });
    this.scrollToNow();
    this.placeShiftHandle();
  }

  /** つまみは「最新の足の右端 = 余白の始まり」に置く */
  private placeShiftHandle() {
    const ts = this.chart.timeScale();
    const o = ts.options();
    this.shiftHandle.style.left = `${ts.width() - o.rightOffset * o.barSpacing}px`;
  }

  /**
   * 拡大縮小と価格の目盛り（ドラッグで伸ばした分）を初めの状態に戻す。
   * 見ている場所はそのまま（右端の位置を変えずに、足の幅だけ初めの大きさにする）
   */
  resetZoom() {
    const ts = this.chart.timeScale();
    const r = ts.getVisibleLogicalRange();
    this.spacing = DEFAULT_BAR_SPACING;
    if (r && ts.width() > 0) ts.setVisibleLogicalRange({ from: r.to - ts.width() / DEFAULT_BAR_SPACING, to: r.to });
    else ts.applyOptions({ barSpacing: DEFAULT_BAR_SPACING });
    for (const pane of this.chart.panes()) for (const s of pane.getSeries()) s.priceScale().applyOptions({ autoScale: true });
  }

  /** zoom で決めて、まだチャートに反映されていない範囲（ホイールは 1 フレームに何回も届くので、続けて重ねる） */
  private zoomRange: { from: number; to: number } | null = null;

  /**
   * 拡大・縮小。右端（右の余白込みの右端）を動かさずに、見える本数を変える（TradingView と同じ。
   * チャートの部品の barSpacing の設定は、続けて変えると効かないことがあるので、見える範囲で決める）
   */
  zoom(factor: number) {
    const ts = this.chart.timeScale();
    const r = this.zoomRange ?? ts.getVisibleLogicalRange();
    const w = ts.width();
    if (!r || w <= 0) return;
    // 足の幅は 1〜60px の間
    const bars = Math.max(w / 60, Math.min(w, (r.to - r.from) / factor));
    const next = { from: r.to - bars, to: r.to };
    ts.setVisibleLogicalRange(next);
    this.spacing = w / bars;
    if (!this.zoomRange) requestAnimationFrame(() => (this.zoomRange = null));
    this.zoomRange = next;
  }

  /** 十字線を出しているときに、左ボタンで測る始まり（押した所） */
  private measureFrom: { x: number; y: number; logical: number; price: number } | null = null;
  private measureEl: SVGSVGElement;

  /** マウスの所（ローソク足の欄の中での位置と、足の位置・価格） */
  private pointAt(e: MouseEvent): { x: number; y: number; logical: number; price: number } | null {
    const r = this.el.getBoundingClientRect();
    const x = Math.max(0, Math.min(this.chart.timeScale().width(), e.clientX - r.left));
    const y = Math.max(0, Math.min(this.chart.panes()[0]?.getHeight() ?? r.height, e.clientY - r.top));
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.series.coordinateToPrice(y);
    return logical === null || price === null ? null : { x, y, logical, price };
  }

  /** 押した所から p までの点線と「本数 / pips / 価格」を描く */
  private drawMeasure(p: { x: number; y: number; logical: number; price: number }) {
    const a = this.measureFrom!;
    const bars = Math.round(p.logical) - Math.round(a.logical);
    const pips = (p.price - a.price) / this.host.pip();
    // 本数の横に、2 つの足の時刻の差（週末の休みも含めた実際の時間）を「1d 2h 5m」で出す
    const mins = Math.round(Math.abs(this.mapper.toTime(Math.round(p.logical)) - this.mapper.toTime(Math.round(a.logical))) / 60_000);
    const [dd, hh, mm] = [Math.floor(mins / 1440), Math.floor((mins % 1440) / 60), mins % 60];
    const span = [dd ? `${dd}d` : '', dd || hh ? `${hh}h` : '', `${mm}m`].filter(Boolean).join(' ');
    const text = `${bars} 本 (${span}) / ${pips.toFixed(1)} pips / ${p.price.toFixed(this.host.digits())}`;
    const w = this.chart.timeScale().width();
    // 札はマウスの右下。端からはみ出すときは反対側へ
    const tw = text.length * 7 + 12;
    const lx = p.x + 14 + tw > w ? p.x - 14 - tw : p.x + 14;
    const ly = p.y + 30 > (this.chart.panes()[0]?.getHeight() ?? 0) ? p.y - 30 : p.y + 10;
    const color = pips >= 0 ? '#38bdf8' : '#de7a7a';
    this.measureEl.innerHTML = `<line x1="${a.x}" y1="${a.y}" x2="${p.x}" y2="${p.y}" stroke="${color}" stroke-width="1.5" stroke-dasharray="5 4" />
      <circle cx="${a.x}" cy="${a.y}" r="3" fill="${color}" />
      <rect x="${lx}" y="${ly}" width="${tw}" height="20" rx="4" fill="#161b22" stroke="${color}" />
      <text x="${lx + 6}" y="${ly + 14}" fill="#e6edf3" font-size="12" font-family="system-ui, sans-serif">${text}</text>`;
  }

  private renderStyleBar() {
    const d = this.drawings.selected();
    // テキストは今の文字の大きさがどの段階か（4 隅で変えて段階に無ければ、どれも光らせない）
    const w = d ? (d.kind === 'text' ? TEXT_SIZES.indexOf(this.drawings.textSizeOf(d)) + 1 : this.drawings.lineWidthOf(d)) : 0;
    const st = d?.style ?? 'solid';
    const palette = this.host.palette();
    const key = d ? `${d.id}:${w}:${st}:${rayOn(d)}:${d.custom ?? ''}:${!!d.locked}:${!!d.callout}:${!!d.alert}:${palette.join()}` : '';
    if (key === this.styleBarKey) return this.syncPriceInputs();
    this.styleBarKey = key;
    this.styleBar.hidden = !d;
    if (!d) return;
    const names: Record<LineKind, string> = { solid: '実線', dotted: '点線', dashed: '破線' };
    const isText = d.kind === 'text';
    // トレード済みの印は、丸 4 つが印の大きさで、線の種類は無い
    const isStamp = d.kind === 'stamp';
    // 価格を数値で決める欄（水平線は 1 つを並びの中に、リスクリワードは 3 つを下の段に）
    const fields = priceFields(d.kind);
    const prices = fields.length
      ? `<div class="prices ${fields.length > 1 ? 'below' : ''}">${fields
          .map((f) => `<label>${f.name}<input type="text" inputmode="decimal" data-k="${f.k}" ${d.locked ? 'readonly' : ''} title="${d.locked ? 'ロック中は変えられない' : '数値で決める（Enter で決定・Esc でやめる）'}" /></label>`)
          .join('')}</div>`
      : '';
    this.styleBar.innerHTML =
      '<b class="grip" title="つかんで欄を動かす">⋮⋮</b>' +
      [1, 2, 3, 4]
        .map((n) => `<button type="button" data-w="${n}" class="${n === w ? 'on' : ''}" title="${isText ? '文字の大きさ' : isStamp ? '印の大きさ' : '線の太さ'} ${n}"><span style="width:${n * 2 + 3}px;height:${n * 2 + 3}px"></span></button>`)
        .join('') +
      // テキストには線の種類が無い（丸 4 つは文字の大きさ）
      (isText || isStamp
        ? ''
        : '<i></i>' +
          LINE_KINDS.map(
            (k) =>
              `<button type="button" data-s="${k}" class="${k === st ? 'on' : ''}" title="${names[k]}"><svg width="30" height="10"><line x1="2" y1="5" x2="28" y2="5" stroke="currentColor" stroke-width="2" stroke-dasharray="${lineDash(k, 2).join(' ')}" /></svg></button>`,
          ).join('')) +
      (hasRay(d.kind)
        ? `<i></i><button type="button" data-ray="1" class="ray ${rayOn(d) ? 'on' : ''}" title="レイ（右へ延ばす）。押すたびに延ばす・延ばさないを切り替える">R</button>`
        : '') +
      (isText
        ? `<i></i><button type="button" data-callout="1" class="${d.callout ? 'on' : ''}" title="吹き出しにする・ふつうの文字に戻す（吹き出しはしっぽの先をドラッグして、指したい所へ向ける）">💬</button>`
        : '') +
      '<i></i>' +
      palette
        .map((c) => `<button type="button" data-c="${escAttr(c)}" class="swatch ${d.custom === c ? 'on' : ''}" title="この色にする（右クリックで一覧から消す）"><span style="background:${escAttr(c)}"></span></button>`)
        .join('') +
      `<button type="button" data-c="" class="swatch ${d.custom ? '' : 'on'}" title="描いた時間足の色に戻す">↺</button>` +
      '<button type="button" data-add="1" title="色を選んで一覧に足す（この図形にも当てる）">＋</button><input type="color" hidden />' +
      (d.kind === 'hline'
        ? `<i></i><button type="button" data-alert="1" class="${d.alert ? 'on' : ''}" title="${d.alert ? 'アラート（ライブで価格がこの線に届いたら鳴らして、線ごと消す）。押すとふつうの水平線に戻す' : 'アラートにする（右端の白い点線になる。ライブで価格が届いたら、音・画面・Mac の通知で知らせて線ごと消す）'}">🔔</button>`
        : '') +
      `<i></i><button type="button" data-lock="1" class="${d.locked ? 'on' : ''}" title="${d.locked ? 'ロック中（動かせない・消せない）。押すと外す' : 'ロックする（動かせない・消せないようにする）'}">${d.locked ? '🔒' : '🔓'}</button>` +
      (prices && fields.length === 1 ? '<i></i>' : '') +
      prices;
    this.syncPriceInputs();
    this.placeStyleBar(this.host.styleBarPos());
  }

  /** 価格の欄を今の図形の値にする（打っている途中の欄はそのまま） */
  private syncPriceInputs() {
    const d = this.drawings.selected();
    if (!d) return;
    for (const input of this.styleBar.querySelectorAll<HTMLInputElement>('.prices input')) {
      const pt = d.points[Number(input.dataset.k)];
      if (pt && input !== document.activeElement) input.value = pt.p.toFixed(this.drawings.digits);
    }
  }

  /** 欄を置く（チャートの右端・上端からの距離。決めていなければ価格の目盛りの手前の右上）。チャートからはみ出さないようにする */
  private placeStyleBar(pos: { right: number; top: number } | null) {
    const p = pos ?? { right: this.chart.priceScale('right').width() + 8, top: 6 };
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    const bw = this.styleBar.offsetWidth;
    const bh = this.styleBar.offsetHeight;
    this.styleBar.style.right = `${Math.max(0, Math.min(w - bw, p.right))}px`;
    this.styleBar.style.top = `${Math.max(0, Math.min(h - bh, p.top))}px`;
  }

  /** マウスが乗っているか（十字線をほかのチャートに出す元） */
  private mouseInside = false;

  /** ほかのチャートの十字線に合わせる: t（UTC）を含む足に縦の線、price に横の線。null なら消す */
  mirrorCrosshair(at: { t: number; price: number } | null) {
    if (this.el.hidden || this.mouseInside) return;
    const i = at ? Math.floor(this.mapper.toLogical(at.t) + 1e-9) : -1;
    const bar = i >= 0 ? this.series.dataByIndex(i) : null;
    // その足が画面の外なら出さない（画面の端に半端な時刻の札が出た）
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!at || !bar || !r || i < r.from || i > r.to) return this.chart.clearCrosshairPosition();
    this.chart.setCrosshairPosition(at.price, bar.time, this.series);
  }

  setCrosshair(on: boolean) {
    this.chart.applyOptions({ crosshair: { mode: on ? CrosshairMode.Normal : CrosshairMode.Hidden } });
    if (!on) this.drawings.setFutureCrosshair(null);
  }

  setActive(on: boolean) {
    this.el.classList.toggle('active', on);
  }
}
