import { describe, expect, it } from 'vitest';
import { line, LineSender } from '../server/line';

const keys = async () => ({ user: `U${'a'.repeat(32)}`, token: 'secret' });
function fake(statuses: (number | 'down')[], used = 0) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const http = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('consumption')) return new Response(JSON.stringify({ totalUsage: used }));
    if (url.endsWith('quota')) return new Response(JSON.stringify({ type: 'limited', value: 200 }));
    const s = statuses.shift() ?? 200;
    if (s === 'down') throw new Error('down');
    return new Response('{}', { status: s });
  }) as unknown as typeof fetch;
  return { calls, http };
}

describe('LINE に送る', () => {
  it('自分にだけ push する', async () => {
    const f = fake([200]);
    await new LineSender(async () => true, keys, f.http).alert('USDJPY 150', '届きました');
    expect(f.calls[0].url).toBe('https://api.line.me/v2/bot/message/push');
    expect(JSON.parse(f.calls[0].init!.body as string)).toEqual({ to: `U${'a'.repeat(32)}`, messages: [{ type: 'text', text: '🔔 USDJPY 150\n届きました' }] });
  });
  it('切のとき・テストのときは送らない', async () => {
    const f = fake([]);
    await new LineSender(async () => false, keys, f.http).alert('a', 'b');
    expect(f.calls).toEqual([]);
    expect(await line.usage()).toEqual({ configured: false });
  });
  it('つながらなければ同じ目印で 1 回だけ送り直す。409 は届いている', async () => {
    const f = fake(['down', 409]);
    await new LineSender(async () => true, keys, f.http).send('a');
    const k = f.calls.map((c) => (c.init!.headers as Record<string, string>)['X-Line-Retry-Key']);
    expect(k.length).toBe(2);
    expect(k[0]).toBe(k[1]);
  });
  it('失敗は Mac の通知で知らせ、トークンを文に出さない', async () => {
    const warns: string[] = [];
    await new LineSender(async () => true, keys, fake([429]).http, (t, b) => warns.push(`${t} ${b}`)).alert('a', 'b');
    expect(warns).toEqual(['LINE に送れませんでした 今月の LINE の枠（無料は 200 通）を使い切ったか、送りすぎです']);
  });
  it('残りが少なければ月に 1 回知らせる', async () => {
    const warns: string[] = [];
    const s = new LineSender(async () => true, keys, fake([], 185).http, (_t, b) => warns.push(b));
    await s.alert('a', 'b');
    await s.alert('a', 'b');
    expect(warns).toEqual(['今月はあと 15 通です']);
  });
  it('10 分に 20 通まで', async () => {
    const s = new LineSender(async () => true, keys, fake([]).http);
    for (let i = 0; i < 20; i++) await s.send('a', 0);
    await expect(s.send('a', 1000)).rejects.toThrow('20 通');
    await s.send('a', 10 * 60_000);
  });
});
