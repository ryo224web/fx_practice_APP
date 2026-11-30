// RCI のサブウィンドウに置くアラートの線（2026-11-30）。価格のアラートと同じく、右端の短い点線と目盛りの札だけを出す。
// 点線をドラッグで動かし、右クリックで消す。見張るのは開発サーバー（server/priceAlerts.ts）。

import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';

export interface RciAlertLine {
  id: string;
  /** RCI の期間 */
  period: number;
  /** 値（inside なら ± の幅） */
  level: number;
  /** ±level の内側に入ったら（そうでなければ、level に来たら） */
  inside: boolean;
}

const WIDTH = 90;
const GRAB = 5;

export class RciAlertOverlay implements ISeriesPrimitive<Time> {
  series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: () => void = () => {};
  private width = 0;

  constructor(
    /** この段に出している線（期間と色） */
    readonly lines: { period: number; color: string }[],
    private readonly alerts: () => RciAlertLine[],
  ) {}

  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<SeriesType>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() {
    this.series = null;
  }
  refresh() {
    this.requestUpdate();
  }

  /** この段に出す点線（inside は上下 2 本） */
  private marks(): { a: RciAlertLine; v: number; y: number; color: string }[] {
    const out: { a: RciAlertLine; v: number; y: number; color: string }[] = [];
    for (const a of this.alerts()) {
      const line = this.lines.find((l) => l.period === a.period);
      if (!line) continue;
      for (const v of a.inside ? [a.level, -a.level] : [a.level]) {
        const y = this.series?.priceToCoordinate(v);
        if (y != null) out.push({ a, v, y, color: line.color });
      }
    }
    return out;
  }

  /** x, y（この段の左上から）にある点線。無ければ null */
  hit(x: number, y: number): RciAlertLine | null {
    if (x < this.width - WIDTH || x > this.width) return null;
    let best: { a: RciAlertLine; d: number } | null = null;
    for (const m of this.marks()) {
      const d = Math.abs(m.y - y);
      if (d <= GRAB && (!best || d < best.d)) best = { a: m.a, d };
    }
    return best?.a ?? null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target) => {
            target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
              this.width = mediaSize.width;
              ctx.save();
              ctx.font = '10px system-ui, sans-serif';
              ctx.textAlign = 'right';
              ctx.textBaseline = 'middle';
              for (const m of this.marks()) {
                ctx.strokeStyle = m.color;
                ctx.fillStyle = m.color;
                ctx.lineWidth = 2;
                ctx.setLineDash([2, 3]);
                ctx.beginPath();
                ctx.moveTo(mediaSize.width - WIDTH + 34, m.y);
                ctx.lineTo(mediaSize.width, m.y);
                ctx.stroke();
                ctx.fillText(`RCI${m.a.period}`, mediaSize.width - WIDTH + 31, m.y);
              }
              ctx.restore();
            });
          },
        }),
      },
    ];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.marks().map((m) => ({
      coordinate: () => m.y,
      text: () => (m.a.inside ? `±${m.a.level}` : String(m.a.level)),
      textColor: () => '#000',
      backColor: () => m.color,
      visible: () => true,
      tickVisible: () => true,
    }));
  }
}

/** 置く値: -100〜100 の整数。よく使う値（0・±20・±80・±95）の近くならその値 */
export function snapRci(v: number): number {
  const c = Math.max(-100, Math.min(100, Math.round(v)));
  for (const s of [0, 20, -20, 80, -80, 95, -95]) if (Math.abs(c - s) <= 3) return s;
  return c;
}
