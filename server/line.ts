// アラートを LINE にも送る（2026-11-30）。自分専用の LINE 公式アカウントから、自分にだけ送る（Messaging API の push）。
// 送り先（自分のユーザーID）とトークンは Mac のキーチェーンに置き、ファイルには書かない:
//   サービス名 fxp-line-user・fxp-line-token、アカウント fx_practice
// 無料の枠は月 200 通。使い切ると LINE には届かないが、Mac の通知と音はそのまま出る。

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { macNotify } from './priceAlerts.ts';
import { DEFAULT_PROJECT_DIR } from './projectStore.ts';

const API = 'https://api.line.me/v2/bot/message';
/** 続けて送りすぎないように（無料の枠を一気に使い切らないため） */
const BURST = 20;
const BURST_MS = 10 * 60_000;
/** 残りがこれ以下になったら Mac の通知で知らせる */
const LOW = 20;

export interface LineKeys {
  user: string;
  token: string;
}

function keychain(name: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('security', ['find-generic-password', '-a', 'fx_practice', '-s', name, '-w'], { timeout: 10_000 }, (e, out) => resolve(e ? '' : out.trim()));
  });
}

async function keysFromKeychain(): Promise<LineKeys | null> {
  const [user, token] = await Promise.all([keychain('fxp-line-user'), keychain('fxp-line-token')]);
  return /^U[0-9a-f]{32}$/.test(user) && token ? { user, token } : null;
}

export class LineSender {
  private sent: number[] = [];
  private warned = '';

  constructor(
    private readonly isOn: () => Promise<boolean>,
    private readonly keys: () => Promise<LineKeys | null> = keysFromKeychain,
    private readonly http: typeof fetch = fetch,
    private readonly warn: (title: string, body: string) => void = macNotify,
  ) {}

  /** 自分に送る。送れなければ理由を投げる */
  async send(text: string, now = Date.now()): Promise<void> {
    const k = await this.keys();
    if (!k) throw new Error('キーチェーンに LINE のユーザーID かトークンがありません');
    this.sent = this.sent.filter((t) => now - t < BURST_MS);
    if (this.sent.length >= BURST) throw new Error(`10 分間に ${BURST} 通を超えたので送りませんでした`);
    this.sent.push(now);
    // 届いたか分からないときに送り直しても 2 通にならないよう、同じ目印を付ける
    const init = (): RequestInit => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.token}`, 'X-Line-Retry-Key': retry },
      body: JSON.stringify({ to: k.user, messages: [{ type: 'text', text: text.slice(0, 500) }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const retry = randomUUID();
    let res: Response | null = null;
    for (let i = 0; i < 2; i++) {
      try {
        res = await this.http(`${API}/push`, init());
        if (res.status < 500) break;
      } catch (e) {
        if (i === 1) throw new Error(`LINE につながりません（${e instanceof Error ? e.message : e}）`);
      }
    }
    // 409 は、前の送り直しの分がもう届いている
    if (!res || (!res.ok && res.status !== 409)) throw new Error(why(res?.status ?? 0));
  }

  /** 今月の枠と使った数 */
  async usage(): Promise<{ configured: boolean; limit?: number | null; used?: number; error?: string }> {
    const k = await this.keys();
    if (!k) return { configured: false };
    try {
      const get = async (p: string) => {
        const r = await this.http(`${API}/${p}`, { headers: { Authorization: `Bearer ${k.token}` }, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(why(r.status));
        return (await r.json()) as { value?: number; totalUsage?: number };
      };
      const [q, c] = await Promise.all([get('quota'), get('quota/consumption')]);
      return { configured: true, limit: q.value ?? null, used: c.totalUsage ?? 0 };
    } catch (e) {
      return { configured: true, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** アラートが鳴ったとき。入れていれば送る（失敗しても、ほかの通知は止めない） */
  async alert(title: string, body: string): Promise<void> {
    if (!(await this.isOn())) return;
    try {
      await this.send(`🔔 ${title}\n${body}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[fxp-line] ${msg}`);
      this.warn('LINE に送れませんでした', msg);
      return;
    }
    const u = await this.usage();
    if (u.limit == null || u.used === undefined || u.limit - u.used > LOW) return;
    const month = new Date().toISOString().slice(0, 7);
    if (this.warned === month) return;
    this.warned = month;
    this.warn('LINE の残りが少なくなりました', `今月はあと ${Math.max(0, u.limit - u.used)} 通です`);
  }

  /** GET /api/line → 枠と使った数、POST /api/line → テスト送信 */
  async handle(req: IncomingMessage, res: ServerResponse) {
    const json = (status: number, v: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(v));
    };
    if (req.method === 'GET') return json(200, await this.usage());
    // ほかのページから勝手に送らせない（JSON の送信は、ほかのサイトからだとブラウザが止める）
    if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return json(405, { error: 'method not allowed' });
    try {
      await this.send('🔔 FP アラートのテストです');
      return json(200, { ok: true });
    } catch (e) {
      return json(200, { error: e instanceof Error ? e.message : String(e) });
    }
  }
}

function why(status: number): string {
  if (status === 401) return 'LINE のトークンが違うか、取り消されています';
  if (status === 429) return '今月の LINE の枠（無料は 200 通）を使い切ったか、送りすぎです';
  if (status === 400) return 'LINE の送り先（ユーザーID）が違います';
  return `LINE がエラーを返しました（${status}）`;
}

/** 共通の設定の lineAlert（読めないときは、最後に読めた値） */
function readOn(): () => Promise<boolean> {
  let last = false;
  return async () => {
    try {
      last = !!(JSON.parse(await readFile(path.join(DEFAULT_PROJECT_DIR, 'settings.json'), 'utf8')) as { lineAlert?: boolean }).lineAlert;
    } catch {
      // Dropbox が書きかけなど
    }
    return last;
  };
}

/** 本物の保存先で動いているときだけ送る（動作確認のサーバー・テストからは送らない） */
export const line = process.env.FXP_PROJECT_DIR || process.env.VITEST ? new LineSender(async () => false, async () => null) : new LineSender(readOn());

/** Mac の通知と LINE */
export function notifyAll(title: string, body: string) {
  macNotify(title, body);
  void line.alert(title, body).catch((e) => console.warn(`[fxp-line] ${e}`));
}
