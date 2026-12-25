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
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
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
