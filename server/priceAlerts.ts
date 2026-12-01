// 価格のアラート（全部のプロジェクトで共通。2026-11-27）。
// それまでは水平線の図形としてプロジェクトの中に持ち、FP の画面が「今開いているプロジェクトの、今出している銘柄」だけを
// ライブの間に見ていたので、プロジェクトや銘柄を切り替えると鳴らなかった。
// ここでは開発サーバー（FX Practice を開いている間は動いている）が、T580 から届く全銘柄の価格でアラートを見張り、
// 届いたら Mac の通知を出して一覧から外し、開いている FP の画面に知らせる（FP は音と画面の知らせを出す）。
//
// 置き場所: プロジェクトの保存先の alerts.json（Dropbox。どの Mac でも同じ）
//   GET  /api/alerts            → { alerts: Alert[] }
//   PUT  /api/alerts/<銘柄>      { alerts: Alert[] } その銘柄のアラートを丸ごと置き換える（FP で置く・動かす・消すたび）
//                                （RCI のアラートは ?kind=rci。価格と RCI は別々に置き換える）
//   GET  /api/alerts/stream     Server-Sent Events。{ type: 'list', alerts } をつないだときと変わるたび、{ type: 'fired', alert, price } を鳴ったとき

import { execFile } from 'node:child_process';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

export interface PriceAlert {
  id: string;
  /** 銘柄（小文字。usdjpy など） */
  sym: string;
  /** 価格 */
  p: number;
  /** 置いた所の時刻（UTC ミリ秒。チャートの線の点に使うだけ） */
  t: number;
  /** 置いた時間足と日時 */
  tf?: string;
  created?: number;
  /** 今の価格に置いた（動かした）日時。サーバーが付ける。途切れていた間の足は、これより後のものだけで鳴らす */
  since?: number;
  /** RCI のアラート（2026-11-30）。このとき p は RCI の値（inside なら ± の幅）、tf は RCI の時間足 */
  rci?: { period: number; inside?: boolean };
}

/** RCI の値が prev から cur へ動いたとき、アラートに当たったか */
export function rciHit(a: Pick<PriceAlert, 'p' | 'rci'>, prev: number, cur: number): boolean {
  if (a.rci?.inside) return Math.abs(prev) > a.p && Math.abs(cur) <= a.p;
  return (prev < a.p && cur >= a.p) || (prev > a.p && cur <= a.p);
}

/** 価格がこれより長く途切れたら（起動した・スリープした）、抜けた足が埋まるまで RCI を見るのを待つ */
const RCI_GAP_MS = 120_000;
const RCI_WARM_MS = 60_000;

export interface AlertTick {
  bid: number;
  /** できかけの 1 分足 */
  bar: { t: number; h: number; l: number } | null;
  /** 一緒に届いた、終わった 1 分足（途切れていた間の足も後から届く） */
  done?: readonly { t: number; h: number; l: number }[];
}

export type AlertEvent = { type: 'list'; alerts: PriceAlert[] } | { type: 'fired'; alert: PriceAlert; price: number; title: string; body: string };

/** Mac の通知センターに出す（文字は引数で渡す。AppleScript の文の中に埋め込まない） */
export function macNotify(title: string, body: string) {
  execFile('osascript', [
    '-e',
    'on run argv',
    '-e',
    'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"',
    '-e',
    'end run',
    title.slice(0, 200),
    body.slice(0, 500),
  ]);
}

/**
 * 前に届いた価格から今の価格までに通った幅（lo〜hi）。価格は数秒〜20 秒おきにしか届かないことがあるので、
 * その間に触って戻った分も、できかけの 1 分足の高値・安値が伸びた所で拾う（同じ足なら伸びた分だけ、新しい足ならその足の高値・安値）
 */
export function passedRange(prev: AlertTick | null, cur: AlertTick): { lo: number; hi: number } | null {
  if (!prev) return null;
  let lo = Math.min(prev.bid, cur.bid);
  let hi = Math.max(prev.bid, cur.bid);
  const b = cur.bar;
  const pb = prev.bar;
  if (b && pb) {
    if (pb.t === b.t) {
      if (b.h > pb.h) hi = Math.max(hi, b.h);
      if (b.l < pb.l) lo = Math.min(lo, b.l);
    } else if (b.t > pb.t) {
      hi = Math.max(hi, b.h);
      lo = Math.min(lo, b.l);
    }
  }
  return lo < hi ? { lo, hi } : null;
}

export class AlertBook {
  private alerts: PriceAlert[] = [];
  private loaded: Promise<void>;
  /**
   * alerts.json を読めなかったときの理由（許可が無い・壊れている）。このときは書かない（空の一覧で上書きすると、
   * ほかの銘柄のアラートが消えるため。2026-11-28 に保存先を読めなくなったことがあった）。次に使うときに読み直す
   */
  private loadError: string | null = null;
  /** 銘柄 → 前に届いた価格 */
  private last = new Map<string, AlertTick>();
  /** 鳴らして外したアラート（古い画面が一覧を送り直しても、生き返らせない） */
  private fired = new Set<string>();
  /** RCI のアラートの ID → 前に見た値 */
  private rciPrev = new Map<string, { key: string; v: number }>();
  /** 銘柄 → 前に価格が届いた時刻と、RCI を見始める時刻 */
  private rciSeen = new Map<string, { at: number; from: number; bar: number; barAt: number }>();
  private rciBusy = new Set<string>();
  /** 銘柄 → 価格が途切れた範囲（UTC）。その間の足が後から届いたら、線に触っていないかを見る */
  private gaps = new Map<string, { from: number; to: number; until: number }>();
  /** 一覧を読んだ時刻（置いた日時の分からない古いアラートは、これより後の足だけで見る） */
  private loadedAt = Date.now();
  readonly subs = new Set<(e: AlertEvent) => void>();

  constructor(
    readonly file: string,
    private notify: (title: string, body: string) => void = macNotify,
  ) {
    this.loaded = this.load();
  }

  private async load() {
    try {
      const v = JSON.parse(await readFile(this.file, 'utf8')) as { alerts?: PriceAlert[] };
      this.alerts = Array.isArray(v.alerts) ? v.alerts.filter((a) => a && typeof a.id === 'string' && Number.isFinite(a.p)) : [];
      this.loadError = null;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        this.alerts = [];
        this.loadError = null;
      } else {
        this.loadError = e instanceof SyntaxError ? 'alerts.json が壊れています' : `alerts.json を読めません（${code ?? String(e)}）`;
        console.warn(`[fxp-alerts] ${this.loadError}`);
      }
    }
  }

  /** 読めていなければ読み直す。それでも読めなければ止める */
  private async ready() {
    await this.loaded;
    if (this.loadError) {
      this.loaded = this.load();
      await this.loaded;
    }
    if (this.loadError) throw new Error(this.loadError);
  }

  async list(): Promise<PriceAlert[]> {
    await this.ready();
    return this.alerts;
  }

  private async save() {
    const tmp = `${this.file}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ alerts: this.alerts }, null, 1));
      await rename(tmp, this.file);
    } catch (e) {
      // 書きかけのファイルを残さない
      await unlink(tmp).catch(() => {});
      throw e;
    }
  }

  private emit(e: AlertEvent) {
    for (const s of this.subs) s(e);
  }

  /** その銘柄の価格（kind が rci なら RCI）のアラートを丸ごと置き換える */
  async replace(sym: string, list: PriceAlert[], kind: 'price' | 'rci' = 'price') {
    await this.ready();
    const now = Date.now();
    const old = new Map(this.alerts.map((a) => [a.id, a]));
    const since = (a: PriceAlert) => {
      const o = old.get(a.id);
      return o && o.p === a.p ? (o.since ?? this.loadedAt) : now;
    };
    const mine = list
      .filter((a) => a && typeof a.id === 'string' && Number.isFinite(a.p) && !this.fired.has(a.id))
      .filter((a) => (kind === 'rci' ? !!a.rci && Number.isInteger(a.rci.period) && a.rci.period >= 2 && !!a.tf : !a.rci))
      .map((a) => ({ id: a.id, sym, p: a.p, t: Number.isFinite(a.t) ? a.t : Date.now(), ...(a.tf ? { tf: a.tf } : {}), ...(a.created ? { created: a.created } : {}), ...(a.rci ? {} : { since: since(a) }), ...(a.rci ? { rci: { period: a.rci.period, ...(a.rci.inside ? { inside: true } : {}) } } : {}) }));
    this.alerts = [...this.alerts.filter((a) => a.sym !== sym || !!a.rci !== (kind === 'rci')), ...mine];
    await this.save();
    this.emit({ type: 'list', alerts: this.alerts });
  }

  /** 価格が届いたとき。通った幅にアラートがあれば鳴らして外す */
  async check(sym: string, tick: AlertTick, digits = 5, label = sym.toUpperCase(), now = Date.now()) {
    await this.loaded;
    if (this.loadError) return;
    if (!(tick.bid > 0)) return;
    const prev = this.last.get(sym) ?? null;
    const range = passedRange(prev, tick);
    this.last.set(sym, { bid: tick.bid, bar: tick.bar ? { t: tick.bar.t, h: tick.bar.h, l: tick.bar.l } : null });
    // 1 本より長く途切れた（T580・MT4 を止めていたなど）。間の足は 10 分ほどの間に後から届くので、覚えておいて見る
    if (prev?.bar && tick.bar && tick.bar.t - prev.bar.t > 60_000) {
      const g = this.gaps.get(sym);
      this.gaps.set(sym, { from: g && g.until > now ? Math.min(g.from, prev.bar.t) : prev.bar.t, to: tick.bar.t, until: now + 15 * 60_000 });
    }
    const gap = this.gaps.get(sym);
    if (gap && gap.until <= now) this.gaps.delete(sym);
    // 足の変わり目の、前の足の終わりの動きも見る
    const from = gap && gap.until > now ? gap.from : (prev?.bar?.t ?? Infinity);
    const to = gap && gap.until > now ? gap.to : (tick.bar?.t ?? -Infinity);
    const bars = (tick.done ?? []).filter((b) => b.t >= from && b.t < to);
    const inRange = (a: PriceAlert) => !!range && a.p >= range.lo && a.p <= range.hi;
    // 置く・動かす前の動きでは鳴らさない（足の始まりより前に置いてあったものだけ）
    const inBars = (a: PriceAlert) => bars.some((b) => b.t >= (a.since ?? this.loadedAt) && a.p >= b.l && a.p <= b.h);
    const hit = this.alerts.filter((a) => a.sym === sym && !a.rci && (inRange(a) || inBars(a)));
    if (!hit.length) return;
    this.alerts = this.alerts.filter((a) => !hit.includes(a));
    for (const a of hit) {
      this.fired.add(a.id);
      const lv = a.p.toFixed(digits);
      const title = `${label} ${lv}`;
      const body = inRange(a) ? `価格が ${lv} に届きました（今 ${tick.bid.toFixed(digits)}）` : `価格が途切れていた間などに ${lv} に届いていました（今 ${tick.bid.toFixed(digits)}）`;
      this.notify(title, body);
      this.emit({ type: 'fired', alert: a, price: tick.bid, title, body });
    }
    await this.save();
    this.emit({ type: 'list', alerts: this.alerts });
  }

  /**
   * 価格が届いたとき、その銘柄の RCI のアラートを見る（前に見た値と比べるので、置いた直後・起動した直後の 1 回目では鳴らさない）。
   * latest は取り込み済みの最後の 1 分足、valueOf は今の RCI の値（足りなければ NaN）
   */
  async checkRci(sym: string, tick: AlertTick, latest: number | null, valueOf: (tf: string, period: number) => Promise<number>, now = Date.now()) {
    await this.loaded;
    if (this.loadError || !tick.bar || !(tick.bid > 0)) return;
    let s = this.rciSeen.get(sym);
    if (!s || now - s.at > RCI_GAP_MS) s = { at: now, from: now + RCI_WARM_MS, bar: NaN, barAt: now };
    s.at = now;
    if (s.bar !== tick.bar.t) {
      s.bar = tick.bar.t;
      s.barAt = now;
    }
    this.rciSeen.set(sym, s);
    const mine = this.alerts.filter((a) => a.sym === sym && a.rci && a.tf);
    for (const a of mine) if (now < s.from) this.rciPrev.delete(a.id);
    if (!mine.length || now < s.from || this.rciBusy.has(sym)) return;
    // 足の変わり目は、終わった 1 分足が取り込まれるのを待つ（その分が無いと、前の足の終値が少し違う）。5 秒たっても無ければ取引が無かった
    if ((latest ?? -Infinity) < tick.bar.t - 60_000 && now - s.barAt < 5000) return;
    this.rciBusy.add(sym);
    try {
      for (const a of mine) {
        const v = await valueOf(a.tf!, a.rci!.period);
        if (!Number.isFinite(v)) continue;
        const key = `${a.p}:${!!a.rci!.inside}:${a.tf}:${a.rci!.period}`;
        const prev = this.rciPrev.get(a.id);
        this.rciPrev.set(a.id, { key, v });
        // 計算している間に消した・動かしたものは鳴らさない
        if (prev?.key !== key || !this.alerts.includes(a) || !rciHit(a, prev.v, v)) continue;
        this.alerts = this.alerts.filter((x) => x !== a);
        this.rciPrev.delete(a.id);
        this.fired.add(a.id);
        const title = `${sym.toUpperCase()} ${a.tf} RCI${a.rci!.period}`;
        const body = `${a.rci!.inside ? `±${a.p} の内側に入りました` : `${a.p} に来ました`}（今 ${v.toFixed(1)}）`;
        this.notify(title, body);
        this.emit({ type: 'fired', alert: a, price: v, title, body });
        await this.save();
        this.emit({ type: 'list', alerts: this.alerts });
      }
    } finally {
      this.rciBusy.delete(sym);
    }
  }

  /** /api/alerts の入口（kind は ?kind=rci のとき rci） */
  async handle(req: IncomingMessage, res: ServerResponse, sub: string, kind: 'price' | 'rci' = 'price') {
    const json = (status: number, v: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(v));
    };
    if (sub === '/stream') {
      const first = await this.list();
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const send = (e: AlertEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      send({ type: 'list', alerts: first });
      this.subs.add(send);
      const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      req.on('close', () => {
        clearInterval(ping);
        this.subs.delete(send);
      });
      return;
    }
    if (req.method === 'GET' && (sub === '' || sub === '/')) return json(200, { alerts: await this.list() });
    const m = /^\/([a-z0-9]+)$/.exec(sub);
    if (req.method === 'PUT' && m) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { alerts?: PriceAlert[] };
      await this.replace(m[1], Array.isArray(b.alerts) ? b.alerts : [], kind);
      return json(200, { ok: true });
    }
    return json(404, { error: 'not found' });
  }
}

export const alertsFile = (projectDir: string) => path.join(projectDir, 'alerts.json');
