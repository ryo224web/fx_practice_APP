// RCI の向きのモニター（2026-12-04）。M1〜D1 の RCI（初めは 25）がそれぞれ上を向いているか下を向いているかを並べ、
// 全部（外した時間足を除く）が同じ向きのときだけスイッチを ON（緑）にする。時間足を切り替えて見に行かなくても、
// 向きがそろったのに気づけるように。
// 向き = RCI が上がってきているか下がってきているか（できかけの足は今の価格で計算）。余裕（margin）を決めると、
// 上向きの間は一番高い値から margin より大きく下げるまで上向きのまま（小さな押しで ↓ にしない）。向きが決まらなければそろったとはみなさない。

import { rciAt } from '../indicators/calc';

export const MONITOR_TFS = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'] as const;

export interface RciMonitorConfig {
  open: boolean;
  period: number;
  /** 欄の場所（チャートの欄の左上からの距離。px） */
  x: number;
  y: number;
  /** そろったかを見るときに外す時間足 */
  off: string[];
  /** 余裕（RCI の値の幅）。向きは、逆へこの幅より大きく戻したときだけ変える */
  margin: number;
  /** 文字の大きさ（px）。欄はこれに合わせて大きくなる。右下の角で変える */
  size?: number;
}

export const MONITOR_SIZE = { def: 12, min: 9, max: 28 };

export const DEFAULT_RCI_MONITOR: RciMonitorConfig = { open: false, period: 25, x: 320, y: 100, off: [], margin: 15 };

export interface RciDir {
  /** 今の RCI（計算できなければ NaN） */
  value: number;
  /** 1 上・-1 下・0 横ばいか計算できない */
  dir: 1 | -1 | 0;
}

/** 余裕つきの向きを決めるために、さかのぼって見る足の数（ここから向きをたどる。十分に前なので、結果は始まりの向きによらない） */
export const LOOKBACK = 200;

/** 終わった足の RCI を覚えておく入れ物（時間足ごと。終値の配列か期間が変われば作り直す） */
export interface RciCache {
  closes: ArrayLike<number> | null;
  period: number;
  values: Float64Array;
}

export const newRciCache = (): RciCache => ({ closes: null, period: 0, values: new Float64Array(0) });

/**
 * 1 つの時間足の向き。closes はその時間足の終値、k は今の足、close は今の価格。
 * newBar は今の価格が k より後の、まだ足の無い新しい足のものか（ライブで新しい 1 分足ができかけているとき）。
 * margin は余裕（RCI の値の幅）。上向きの間は、そこまでの一番高い値から margin より大きく下げたときだけ下向きに変える
 * （下向きも同じ）。0 なら 1 本前の足より下がっただけで変える。上を向いている途中の小さな押しで、すぐ ↓ にならないように（2026-12-04）
 */
export function rciDir(closes: ArrayLike<number>, k: number, period: number, close: number, newBar = false, margin = 0, cache?: RciCache): RciDir {
  const cur = newBar ? k + 1 : k;
  if (k < 0 || cur - period < 0 || !Number.isFinite(close)) return { value: NaN, dir: 0 };
  if (cache && (cache.closes !== closes || cache.period !== period)) {
    cache.closes = closes;
    cache.period = period;
    cache.values = new Float64Array(closes.length).fill(NaN);
  }
  const at = (j: number) => {
    // cur 番目は今の価格で計算する（できかけの足）。それより前は終わった足なので覚えておける
    if (j === cur) return rciAt(closes, cur, period, close);
    if (cache && j < cache.values.length) {
      let v = cache.values[j];
      if (Number.isNaN(v)) v = cache.values[j] = rciAt(closes, j, period);
      return v;
    }
    return rciAt(closes, j, period);
  };
  const value = at(cur);
  const from = Math.max(period - 1, cur - (margin > 0 ? LOOKBACK : 1));
  let dir: 1 | -1 | 0 = 0;
  let ext = at(from);
  for (let j = from + 1; j <= cur; j++) {
    const v = at(j);
    if (!Number.isFinite(v)) continue;
    if (dir === 0) {
      if (v !== ext) dir = v > ext ? 1 : -1;
      ext = v;
    } else if (dir === 1) {
      if (v >= ext) ext = v;
      else if (ext - v > margin) {
        dir = -1;
        ext = v;
      }
    } else if (v <= ext) ext = v;
    else if (v - ext > margin) {
      dir = 1;
      ext = v;
    }
  }
  return { value, dir };
}

/** 外していない時間足が全部同じ向きなら、その向き（1 か -1）。そろっていなければ 0 */
export function aligned(dirs: Record<string, RciDir>, off: readonly string[]): 1 | -1 | 0 {
  let all: 1 | -1 | 0 | null = null;
  for (const tf of MONITOR_TFS) {
    if (off.includes(tf)) continue;
    const d = dirs[tf]?.dir ?? 0;
    if (d === 0) return 0;
    if (all === null) all = d;
    else if (all !== d) return 0;
  }
  return all ?? 0;
}

/** 欄を作る。get は今の設定、set は変えたとき（保存は呼ぶ側）、compute は今の向き（出せないときは null） */
export function setupRciMonitor(
  area: HTMLElement,
  button: HTMLElement,
  get: () => RciMonitorConfig,
  set: (c: RciMonitorConfig) => void,
  compute: (period: number, margin: number) => Record<string, RciDir> | null,
) {
  const panel = document.createElement('div');
  panel.id = 'rci-monitor';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="rm-head" title="ドラッグして動かせます（置いた場所を覚えます）"><b>RCI</b><input type="number" min="2" max="500" step="1" class="rm-period" title="RCI の期間" /><span class="rm-sum"></span><button type="button" class="rm-sw ios-sw" role="switch" aria-checked="false" aria-label="向きがそろっている" tabindex="-1"></button><button type="button" class="rm-close" title="閉じる">×</button></div>
    <div class="rm-foot" title="向きの余裕: RCI が逆へこの幅より大きく戻したときだけ向きを変える（上向きなら、そこまでの一番高い値から何ポイント下げたら ↓ にするか）。0 なら 1 本前より下がっただけで ↓">余裕 <input type="number" min="0" max="100" step="1" class="rm-margin" /> ポイント</div>
    <div class="rm-rows">${MONITOR_TFS.map((tf) => `<div class="rm-row" data-tf="${tf}" title="クリックで、そろったかを見る時間足から外す・戻す"><span class="rm-tf">${tf}</span><span class="rm-arrow"></span><span class="rm-val"></span></div>`).join('')}</div>`;
  const grip = document.createElement('div');
  grip.className = 'rm-resize';
  grip.title = 'ドラッグで大きさを変える（ダブルクリックで元の大きさ）';
  panel.appendChild(grip);
  area.appendChild(panel);
  const period = panel.querySelector<HTMLInputElement>('.rm-period')!;
  const marginEl = panel.querySelector<HTMLInputElement>('.rm-margin')!;
  panel.appendChild(panel.querySelector('.rm-foot')!);
  const sw = panel.querySelector<HTMLElement>('.rm-sw')!;
  const sum = panel.querySelector<HTMLElement>('.rm-sum')!;

  const place = () => {
    const c = get();
    const w = panel.offsetWidth || 170;
    const h = panel.offsetHeight || 150;
    const x = Math.max(0, Math.min(c.x, area.clientWidth - w));
    const y = Math.max(0, Math.min(c.y, area.clientHeight - h));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  };

  const update = () => {
    const c = get();
    panel.hidden = !c.open;
    panel.style.fontSize = `${c.size ?? MONITOR_SIZE.def}px`;
    button.setAttribute('aria-pressed', String(c.open));
    if (!c.open) return;
    if (document.activeElement !== period) period.value = String(c.period);
    const dirs = compute(c.period, c.margin);
    if (document.activeElement !== marginEl) marginEl.value = String(c.margin);
    for (const row of panel.querySelectorAll<HTMLElement>('.rm-row')) {
      const tf = row.dataset.tf!;
      const d = dirs?.[tf];
      row.classList.toggle('off', c.off.includes(tf));
      row.classList.toggle('up', d?.dir === 1);
      row.classList.toggle('down', d?.dir === -1);
      row.querySelector('.rm-arrow')!.textContent = !d ? '' : d.dir === 1 ? '↑' : d.dir === -1 ? '↓' : '→';
      row.querySelector('.rm-val')!.textContent = d && Number.isFinite(d.value) ? d.value.toFixed(1) : '—';
    }
    const a = dirs ? aligned(dirs, c.off) : 0;
    sw.setAttribute('aria-checked', String(a !== 0));
    sw.title = a === 1 ? '全部上向き' : a === -1 ? '全部下向き' : 'そろっていない';
    sum.textContent = a === 1 ? '↑ 一致' : a === -1 ? '↓ 一致' : '';
    sum.className = `rm-sum${a === 1 ? ' up' : a === -1 ? ' down' : ''}`;
    panel.classList.toggle('on', a !== 0);
    place();
  };

  button.addEventListener('click', () => {
    set({ ...get(), open: !get().open });
    update();
  });
  panel.querySelector('.rm-close')!.addEventListener('click', () => {
    set({ ...get(), open: false });
    update();
  });
  period.addEventListener('change', () => {
    const v = Math.round(Number(period.value));
    if (!(v >= 2 && v <= 500)) return void (period.value = String(get().period));
    set({ ...get(), period: v });
    update();
  });
  period.addEventListener('keydown', (ev) => ev.stopPropagation());
  marginEl.addEventListener('change', () => {
    const v = Number(marginEl.value);
    if (!(v >= 0 && v <= 100)) return void (marginEl.value = String(get().margin));
    set({ ...get(), margin: v });
    update();
  });
  marginEl.addEventListener('keydown', (ev) => ev.stopPropagation());
  panel.querySelector('.rm-rows')!.addEventListener('click', (ev) => {
    const tf = (ev.target as HTMLElement).closest<HTMLElement>('.rm-row')?.dataset.tf;
    if (!tf) return;
    const off = get().off.includes(tf) ? get().off.filter((x) => x !== tf) : [...get().off, tf];
    set({ ...get(), off });
    update();
  });
  // 見出しをつかんで動かす（ボタン・数字の欄は除く）
  panel.querySelector<HTMLElement>('.rm-head')!.addEventListener('mousedown', (ev) => {
    if ((ev.target as HTMLElement).closest('button, input') || ev.button !== 0) return;
    ev.preventDefault();
    const a = area.getBoundingClientRect();
    const s = panel.getBoundingClientRect();
    const dx = ev.clientX - s.left;
    const dy = ev.clientY - s.top;
    let next = get();
    const move = (m: MouseEvent) => {
      next = { ...next, x: Math.round(m.clientX - a.left - dx), y: Math.round(m.clientY - a.top - dy) };
      panel.style.left = `${next.x}px`;
      panel.style.top = `${next.y}px`;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      set(next);
      place();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  // 右下の角: 横に動かした幅の割合で文字の大きさを変える（欄の左上は動かさない）
  grip.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const w0 = panel.offsetWidth;
    const size0 = get().size ?? MONITOR_SIZE.def;
    const x0 = ev.clientX;
    let size = size0;
    const move = (m: MouseEvent) => {
      size = Math.round(Math.max(MONITOR_SIZE.min, Math.min(MONITOR_SIZE.max, (size0 * (w0 + m.clientX - x0)) / w0)) * 2) / 2;
      panel.style.fontSize = `${size}px`;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      set({ ...get(), size });
      update();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  grip.addEventListener('dblclick', () => {
    set({ ...get(), size: MONITOR_SIZE.def });
    update();
  });
  window.addEventListener('resize', place);
  return update;
}
