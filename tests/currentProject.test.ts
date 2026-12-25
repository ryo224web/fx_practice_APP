// 開くプロジェクトは機器ごとに覚える（2 台で別々のプロジェクトを開いていて、読み直しても同じものにならない）
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/** 1 つの保存先（共通の一覧）と、機器ごとのブラウザの控え */
let shared: { current: string; order: string[] };
let ids: string[];
const puts: string[] = [];

function device() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string): void => void store.set(k, v),
    removeItem: (k: string): void => void store.delete(k),
  };
}

/** その機器でページを読み込む */
async function open(d: ReturnType<typeof device>) {
  vi.resetModules();
  vi.stubGlobal('localStorage', d);
  const s = await import('../src/state.ts');
  await s.initStore();
  return s;
}

beforeEach(() => {
  ids = ['a', 'b', 'c'];
  shared = { current: 'a', order: ids };
  puts.length = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/projects', '');
    if (init?.method === 'PUT') {
      puts.push(path);
      if (path === '/index') shared = JSON.parse(init.body as string);
      return Response.json({});
    }
    if (path === '') return Response.json({ dir: 'x', host: 'mini', index: shared, projects: ids.map((id) => ({ id, name: id, updated: 1 })), folders: [] });
    return Response.json({ name: path.slice(1), updated: 1, state: null, lock: null });
  });
});
afterEach(() => vi.unstubAllGlobals());

test('別の機器で切り替えても、読み直した機器は自分が開いていたプロジェクトのまま', async () => {
  const mini = device();
  const ipad = device();
  expect((await open(mini)).currentMeta().id).toBe('a');
  // 初めての機器は、共通の一覧のプロジェクトを開く
  const s = await open(ipad);
  expect(s.currentMeta().id).toBe('a');
  await s.switchProject('b');
  expect(shared.current).toBe('b');
  expect((await open(mini)).currentMeta().id).toBe('a');
  expect((await open(ipad)).currentMeta().id).toBe('b');
  // 開き直しただけでは、プロジェクトのファイルには何も書かない
  expect(puts).toEqual(['/index']);
});

test('開いていたプロジェクトが別の機器で消されていたら、共通の一覧のプロジェクトを開く', async () => {
  const mini = device();
  await (await open(mini)).switchProject('c');
  ids = ['a', 'b'];
  shared = { current: 'b', order: ids };
  expect((await open(mini)).currentMeta().id).toBe('b');
});

/** 容量に上限のあるブラウザの控え（本物は 5MB。あふれると setItem が失敗する） */
function smallDevice(limit: number) {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let n = k.length + v.length;
      for (const [key, val] of store) if (key !== k) n += key.length + val.length;
      if (n > limit) throw new Error('QuotaExceededError');
      store.set(k, v);
    },
    removeItem: (k: string): void => void store.delete(k),
  };
}
const KEY = 'fx-practice-project-';

test('控えが満杯でも、切り替えたプロジェクトが開く（届いている控えだけ片付ける）', async () => {
  const d = smallDevice(2000);
  await (await open(d)).switchProject('a');
  // b はファイルに届いている古い控え、c はまだファイルに届いていない控え
  d.setItem(KEY + 'b', JSON.stringify({ updated: 1, state: null }));
  d.setItem(KEY + 'c', JSON.stringify({ updated: 99, state: null }));
  const s = await open(d);
  const used = [...d.store].reduce((n, [k, v]) => n + k.length + v.length, 0);
  d.setItem('pad', 'x'.repeat(2000 - used - 3));
  // 名前の長いプロジェクトへ切り替えると、一覧が大きくなって入らない
  const c = s.listProjects().find((p) => p.id === 'c')!;
  c.name = 'cccccccccccccccc';
  await s.switchProject('c');
  expect((await open(d)).currentMeta().id).toBe('c');
  expect(d.store.has(KEY + 'b')).toBe(false);
  expect(d.store.has(KEY + 'c')).toBe(true);
});

test('片付けても控えに書けなければ、古い記録に戻らず、切り替えた先が開く', async () => {
  const d = smallDevice(1e6);
  await (await open(d)).switchProject('a');
  const s = await open(d);
  d.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  await s.switchProject('b');
  expect((await open(d)).currentMeta().id).toBe('b');
});
