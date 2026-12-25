// 前回の続きから再開するための保存（R1）。プロジェクトごとに保存する。
// - 本体: アプリのサーバー経由でフォルダにファイルで保存する（既定は Dropbox。server/projectStore.ts）
// - 控え: ブラウザの localStorage にも同じものを入れる。サーバーに届かなかった分（閉じる直前など）は、
//   次に開いたとき新しい方を使って取り戻す。サーバーが無いときは控えだけで動く
// Dropbox が同期し続けないように、ファイルへの書き込みは 3 秒に 1 回まで（一時停止や切り替えのときはすぐ書く）。

import type { Timeframe } from './core/candles';
import type { DisplayZone } from './core/time';
import type { Drawing } from './chart/drawings';
import type { IndicatorConfig } from './chart/indicators';
import type { Mt4Trade } from './mt4/history';
import type { PropRules } from './trade/prop';
import type { Action, Baseline } from './trade/account';
import type { Ledger } from './trade/ledger';

export interface TestState {
  /** 検証を始めた時刻 */
  startTime: number;
  initialBalance: number;
  leverage: number;
  /** 口座の出発点（銘柄を切り替えるとその時点に更新する） */
  baseline: Baseline;
  actions: Action[];
  /**
   * 銘柄ごとの固定スプレッド（pips）。Ask = Bid + スプレッド で、データの Ask は使わない。
   * 無い検証（固定スプレッドを入れる前に始めたもの）は、データの Ask を使う
   */
  spreadPips?: Record<string, number>;
  /**
   * 口座の中身。'mt4' なら読み込んだ MT4 履歴の取引をそのまま口座にする（実際のトレードの振り返り用。自分では注文できない）。
   * 無ければ仮想の取引（自分で注文する）
   */
  source?: 'virtual' | 'mt4';
  /** 計算結果（月ごとの区切りと口座履歴）。開き直しや巻き戻しを速くするために残す（操作の記録から作り直せる） */
  ledger?: Ledger;
}

/** EasyOrder の入力（リスクと S/L・T/P の位置） */
export interface EasyOrderState {
  open: boolean;
  mode: 'market' | 'pending';
  risk: number;
  riskUnit: 'pct' | 'jpy';
  entry: number | null;
  sl: number | null;
  tp: number | null;
  /** T/P を RR に連動させる比率（1 なら 1:1。S/L・エントリーを動かすと T/P が付いてくる）。無ければ連動しない */
  rr?: number | null;
  /** 欄を置いた場所（チャートの欄の左上からの px）。無ければ左上 */
  pos?: { x: number; y: number };
  /** T/P を置かない（T/P なしで注文する手法を試すとき。2026-12-04） */
  noTp?: boolean;
}

/** 読み込んだ MT4 の取引履歴 */
export interface Mt4State {
  fileName: string;
  trades: Mt4Trade[];
  /** 時刻のずれ（時間）。サーバー時刻 → UTC の変換の後に足す。銘柄ごとの判定が無いときに使う */
  offsetHours: number;
  matched: number;
  checked: number;
  /** 銘柄ごとに自動判定したずれ。価格が足に収まった件数 / 調べた件数 */
  bySymbol?: Record<string, { hours: number; matched: number; checked: number }>;
  /** MT4 の EA（R_ExportBarsHistory）が書き出す履歴を自動で読み込む（届くたびに丸ごと差し替える） */
  auto?: boolean;
  /**
   * MT5 の口座番号（Funded7 など。T580 の MT5 の EA が書く、その口座のファイルだけを読む）。無ければ MT4（TitanFX）。
   * 札も口座ごとに分ける
   */
  account?: string;
  /** MT5 の口座の名前（画面の印。"Funded7" など） */
  label?: string;
  /** この月（"2026-10"。サーバー時刻）に決済した取引だけを使う。無ければ全部 */
  month?: string;
}

/** チャートの並べ方: 1 枚 / 左右に 2 枚 / 上下に 2 枚 / 2×2 */
/** 3l: 左に上下 2 枚・右に 1 枚（2026-12-02） */
export type Layout = '1' | '2h' | '2v' | '3l' | '4';

/** チャートごとの設定 */
export interface PaneState {
  tf: Timeframe;
  /** 以前の保存（チャートごとのインジケーター）。今は時間足ごとの indicatorSets を使う */
  indicators?: IndicatorConfig;
}

export interface AppState {
  version: 1;
  symbol: string;
  /** 以前の保存（チャート 1 枚）の時間足。今は panes を使う */
  tf: Timeframe;
  zone: DisplayZone;
  /** 最後に見えている 1 分足の時刻（UTC） */
  cursor: number;
  /** 再生速度（SPEEDS の何番目か） */
  speed: number;
  pauseOnFill: boolean;
  lots: number;
  terminalTab: string;
  /** 成績タブで見る取引（仮想の取引か、読み込んだ MT4 の履歴か） */
  statsSource?: 'virtual' | 'mt4';
  terminalHeight: number;
  test: TestState | null;
  drawings: Record<string, Drawing[]>;
  /** 以前の保存のインジケーター。今は panes を使う */
  indicators?: IndicatorConfig;
  layout?: Layout;
  /** 時間足ごとのインジケーターの設定（チャートの時間足を変えると、その時間足の設定に切り替わる） */
  indicatorSets?: Record<string, IndicatorConfig>;
  /** 時間足ごとの図形の色（決めていない時間足は初期値） */
  tfColors?: Record<string, string>;
  /** 図形の種類ごとの線の太さ（1〜4。無ければ 2） */
  lineWidths?: Partial<Record<string, number>>;
  /** フィボナッチ・エクスパンションの水準（割合。0.618 など）。無ければ初期値（MT4 と同じ）。全部の図形で共通 */
  fiboLevels?: { fibo?: number[]; fiboexp?: number[] };
  /** ツールバーに出さない時間足（ツールバーの時間足を右クリックして選ぶ） */
  hiddenTfs?: string[];
  /** 保有中・待機中の注文の線（エントリー・S/L・T/P）を隠しているか（チャートの右クリック） */
  hideTradeLines?: boolean;
  /** いつもライブ: このプロジェクトを開いたらライブで始め、再生・1 本進む/戻るのキーでは外さない（● ライブの右クリックで入・切） */
  alwaysLive?: boolean;
  /** このプロジェクトのメモ（ターミナルの「メモ」タブ） */
  note?: string;
  /** 左上のワンクリック注文を隠す */
  hideOneClick?: boolean;
  /** 以前の保存のキーボードのショートカット。今は全部のプロジェクトで共通（src/appSettings.ts）。共通の設定がまだ無いときだけ使う */
  keymap?: Record<string, string[]>;
  /** チャートの右側の余白（足の本数）。全部のチャートで共通 */
  rightOffset?: number;
  /** 4 枚分（表示していないチャートの設定も残す） */
  panes?: PaneState[];
  activePane?: number;
  easyOrder?: EasyOrderState;
  mt4?: Mt4State | null;
  /** プロップの口座の決まり（失格・目標・無取引の期限の帯。MT5 の口座のプロジェクトだけ） */
  prop?: PropRules;
  /** 「MT4 履歴」タブで古い取引を上にする（無ければ新しい取引が上） */
  mt4OldestFirst?: boolean;
  /** 口座履歴の並べ方（損益の見出しのクリックで切り替える） */
  historySort?: 'time' | 'loss' | 'win';
}

export interface ProjectMeta {
  id: string;
  name: string;
  updated: number;
  /** 入れるフォルダ（左上の一覧でまとめて表示する。"実トレード/2026" のように / で区切ると 2 段に見える）。無ければフォルダの外 */
  folder?: string;
}

interface ProjectIndex {
  current: string;
  list: ProjectMeta[];
  /** 空のものも含めたフォルダ（"MT4"・"MT4/GOLD" …）。保存先のフォルダがあれば、その中のフォルダ */
  folders?: string[];
}

/** localStorage の控え（updated で新しい方を判断する） */
interface LocalCopy {
  updated: number;
  state: AppState | null;
  /**
   * この控えの元になったファイルの updated（最後にファイルへ届いた版）。開いたときにファイルの updated がこれと違えば、
   * ファイルはアプリの外（Dropbox のバージョン履歴で戻した、など）で変わったので、控えではなくファイルを使う
   */
  base?: number;
}

const OLD_KEY = 'fx-practice-state-v1';
const INDEX_KEY = 'fx-practice-projects-v1';
const projectKey = (id: string) => `fx-practice-project-${id}`;
const FILE_FORMAT = 'fx-practice-project';
const LOCAL_EVERY = 300;
const REMOTE_EVERY = 3000;
/** 別の Mac が開いていると判断する目安（その Mac は保存のたびに目印を更新する） */
const LOCK_FRESH = 2 * 60_000;

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  const text = JSON.stringify(value);
  if (put(key, text)) return true;
  // 容量超過（5MB まで）。ほかのプロジェクトの控えのうち、もうファイルに届いているものを片付けてから書き直す
  dropSavedCopies(key);
  if (put(key, text)) return true;
  // それでも一覧を書けなければ、古い一覧は残さない（残すと、切り替えても前のプロジェクトが開く）。次は共通の一覧の current を使う
  if (key === INDEX_KEY && remote) localStorage.removeItem(key);
  return false;
}

function put(key: string, text: string): boolean {
  try {
    localStorage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/** 開いたときの、保存先のファイルの版（updated） */
const fileVersions = new Map<string, number>();

/**
 * ほかのプロジェクトの控えを消す。ファイルの方が新しいか同じもの（開いてもファイルを使うので要らない控え）だけで、まだ届いていない控えは残す。
 * 2026-12-25 に、控えが 5MB の上限に当たって「どれを開いているか」を書けず、どれに切り替えても同じプロジェクトが開いた
 */
function dropSavedCopies(except: string) {
  if (!remote) return;
  for (const [id, updated] of fileVersions) {
    const key = projectKey(id);
    if (key === except || id === index.current) continue;
    const copy = readLocal(id);
    if (copy && copy.updated <= updated) localStorage.removeItem(key);
  }
}

/** 前の版の控え（base が無い）で、ファイルより新しくても控えを使うのはこの差まで（閉じる直前の数秒〜数分の分） */
const LEGACY_LOCAL_WINDOW = 5 * 60_000;

/**
 * 開いたとき、ファイルではなくブラウザの控えを使うか。控えが新しく、かつファイルが控えの元の版のまま（アプリの外で変わっていない）とき。
 * Dropbox で古い版に戻したファイルは updated も古いので、時刻だけ比べると控えが勝ってしまう（2026-10-22 に戻した版が上書きされた）
 */
export function localIsNewer(copy: LocalCopy | null, fileUpdated: number): boolean {
  if (!copy || !(copy.updated > fileUpdated)) return false;
  if (copy.base !== undefined) return copy.base === fileUpdated;
  return copy.updated - fileUpdated <= LEGACY_LOCAL_WINDOW;
}

function readLocal(id: string): LocalCopy | null {
  const v = read<LocalCopy | AppState>(projectKey(id));
  if (!v) return null;
  // 以前の形式（state をそのまま入れていた）
  if ('version' in v) return { updated: 0, state: v };
  return v;
}

// ---- 状態（起動時に initStore で読む） ----
let index: ProjectIndex = { current: '', list: [] };
let currentState: AppState | null = null;
let remote = false;
let storeDir = '';
let lockedBy: string | null = null;
/** 保存先を読めない理由（読めていれば null） */
let storeError: string | null = null;

async function api(path: string, method = 'GET', value?: unknown): Promise<Response> {
  const res = await fetch(`/api/projects${path}`, {
    method,
    headers: value === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
  if (res.status === 409) throw new ConflictError();
  if (res.status === 503) {
    const b = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (b?.code === 'store-unreadable') throw new StoreUnreadableError(b.error ?? '保存先を読めません');
  }
  if (!res.ok) throw new Error(`保存先との通信に失敗しました（${res.status}）`);
  return res;
}

/** 別の機器（iPad など）が後から保存していたので、この画面からは書かなかった */
class ConflictError extends Error {}

/**
 * 保存先（Dropbox）を読めないので、サーバーが書くのを断った（Mac が読む許可を外した、など）。
 * 2026-11-28 に、読めないのを「保存先が空」と取り違えて、ブラウザの中のプロジェクトをフォルダの外に書き出したことがあった
 */
export class StoreUnreadableError extends Error {}

let onUnreadable: (msg: string | null) => void = () => {};
/** 保存先を読めなくなった（msg）・また書けるようになった（null）ときに呼ぶ */
export function setUnreadableHandler(f: (msg: string | null) => void) {
  onUnreadable = f;
}
function setStoreError(msg: string | null) {
  if (msg === storeError) return;
  storeError = msg;
  onUnreadable(msg);
}

function localIndex(): ProjectIndex {
  const idx = read<ProjectIndex>(INDEX_KEY);
  if (idx && idx.list.length) return idx;
  // 初めて: 以前の保存があれば「プロジェクト 1」に移す
  const id = crypto.randomUUID();
  const old = read<AppState>(OLD_KEY);
  if (old) write(projectKey(id), { updated: Date.now(), state: old } satisfies LocalCopy);
  const fresh = { current: id, list: [{ id, name: 'プロジェクト 1', updated: Date.now() }] };
  write(INDEX_KEY, fresh);
  return fresh;
}

function putIndex() {
  write(INDEX_KEY, index);
  const folders = Object.fromEntries(index.list.filter((p) => p.folder).map((p) => [p.id, p.folder]));
  if (remote) return api('/index', 'PUT', { current: index.current, order: index.list.map((p) => p.id), folders }).then(() => {});
  return Promise.resolve();
}

/**
 * 起動時に 1 回呼ぶ。保存先のフォルダにまだ何も無ければ、ブラウザの中のプロジェクトを移す。
 * 戻り値の lockedBy は、同じプロジェクトを最近まで開いていた別の Mac の名前
 */
export async function initStore(): Promise<{ remote: boolean; dir: string; lockedBy: string | null }> {
  const local = localIndex();
  try {
    const data = (await (await api('')).json()) as {
      dir: string;
      host: string;
      index: { current: string; order: string[]; folders?: Record<string, string> } | null;
      projects: ProjectMeta[];
      folders?: string[];
      /** 保存先が本当に初めて（何も無い）か。このときだけブラウザの中のプロジェクトを移す */
      fresh?: boolean;
    };
    storeDir = data.dir;
    // プロジェクトが 1 つも無いのに「初めて」でなければ、何かがおかしい（読めていない）。ブラウザの中のものを書き出さない
    if (data.projects.length === 0 && !data.fresh) throw new StoreUnreadableError('保存先にプロジェクトが 1 つも見つかりません（読めていないかもしれません）');
    remote = true;
    fileVersions.clear();
    for (const p of data.projects) if (typeof p.updated === 'number') fileVersions.set(p.id, p.updated);
    if (data.projects.length === 0) {
      for (const p of local.list) {
        const copy = readLocal(p.id);
        await api(`/${p.id}`, 'PUT', { name: p.name, state: copy?.state ?? null, updated: copy?.updated || p.updated });
      }
      index = local;
      await putIndex();
    } else {
      const order = data.index?.order ?? [];
      const list = data.projects.slice().sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.name.localeCompare(b.name);
      });
      // 開くのは、この機器で最後に開いていたプロジェクト（ブラウザの控えの一覧に覚えている）。初めての機器だけ、共通の一覧の current を使う。
      // 共通の current だけで決めていたときは、2 台で別々のプロジェクトを開いていても、読み直すと同じものになった（2026-12-23）
      const current = [local.current, data.index?.current].find((id) => list.some((p) => p.id === id)) ?? list[0].id;
      // フォルダはファイルの置き場所（サーバーが一覧に入れる）。以前 index.json にだけ持っていたフォルダは、ファイルをそこへ移す
      const folders = data.index?.folders ?? {};
      for (const p of list) {
        if (!p.folder) delete p.folder;
        if (!p.folder && folders[p.id]) {
          const moved = (await (await api(`/${p.id}/folder`, 'PUT', { folder: folders[p.id] })).json()) as { folder: string };
          if (moved.folder) p.folder = moved.folder;
        }
      }
      index = { current, list, folders: data.folders ?? [] };
    }
    const file = (await (await api(`/${index.current}`)).json()) as { name: string; updated: number; state: AppState | null; lock: { host: string; time: number } | null };
    const copy = readLocal(index.current);
    if (localIsNewer(copy, file.updated ?? 0)) {
      // 閉じる直前の分がファイルに届いていなかった → 控えの方が新しい
      currentState = copy!.state;
      await api(`/${index.current}`, 'PUT', { name: file.name, state: copy!.state, updated: copy!.updated, base: file.updated ?? 0 });
      remoteBase = copy!.updated;
    } else {
      currentState = file.state;
      remoteBase = file.updated ?? 0;
    }
    lockedBy = file.lock && file.lock.host !== data.host && Date.now() - file.lock.time < LOCK_FRESH ? file.lock.host : null;
  } catch (e) {
    // サーバーに保存先が無い（ビルドしたものを開いた、など）・保存先を読めない → ブラウザの中だけで動く
    if (e instanceof StoreUnreadableError) storeError = e.message;
    remote = false;
    index = local;
    currentState = readLocal(index.current)?.state ?? null;
  }
  write(INDEX_KEY, index);
  return { remote, dir: storeDir, lockedBy };
}

export function storeInfo() {
  return { remote, dir: storeDir, lockedBy, error: storeError };
}

export function currentMeta(): ProjectMeta {
  return index.list.find((p) => p.id === index.current) ?? index.list[0];
}

export function loadState(): AppState | null {
  return currentState && currentState.version === 1 ? currentState : null;
}

export function listProjects(): ProjectMeta[] {
  return index.list;
}

// ---- 保存 ----
/** 今のプロジェクトのファイルに最後に届いた版の updated（控えの base に入れる） */
let remoteBase = 0;
let pending: AppState | null = null;
let localTimer: ReturnType<typeof setTimeout> | undefined;
let remoteTimer: ReturnType<typeof setTimeout> | undefined;
let remoteSaving: Promise<void> = Promise.resolve();
/**
 * この画面がファイルへ送った版（updated）。返事が届く前・届かなかった（途中で切れた）自分の保存を、
 * 「別の機器で保存された」と取り違えて読み直さないように覚えておく（最近の 50 個。2026-12-08）
 */
const sentVersions: number[] = [];

function writeLocalNow() {
  clearTimeout(localTimer);
  localTimer = undefined;
  if (!pending) return;
  const meta = currentMeta();
  meta.updated = Date.now();
  write(projectKey(meta.id), { updated: meta.updated, state: pending, base: remoteBase } satisfies LocalCopy);
  write(INDEX_KEY, index);
}

/**
 * 別の機器で後から保存されていて、この画面からはもう書かない（書くとそちらで進めた分が消える）。
 * 読み直すと、ファイルの方（別の機器で進めた状態）から始まる（控えの base がファイルの版と違うので、控えは使わない）
 */
let conflicted = false;
let onConflict: () => void = () => {};
export function setConflictHandler(f: () => void) {
  onConflict = f;
}
export function isConflicted() {
  return conflicted;
}

function writeRemoteNow(): Promise<void> {
  clearTimeout(remoteTimer);
  remoteTimer = undefined;
  if (!remote || !pending || conflicted) return remoteSaving;
  const meta = currentMeta();
  const value = { name: meta.name, state: pending, updated: meta.updated };
  sentVersions.push(value.updated);
  if (sentVersions.length > 50) sentVersions.shift();
  remoteSaving = remoteSaving.then(() =>
    conflicted
      ? undefined
      : // base は送る直前の値（前の保存が届いてから決まる）
        api(`/${meta.id}`, 'PUT', { ...value, base: remoteBase }).then(
          () => {
            if (meta.id === index.current) remoteBase = value.updated;
            setStoreError(null);
          },
          (e) => {
            if (e instanceof ConflictError && meta.id === index.current && !conflicted) {
              conflicted = true;
              onConflict();
            }
            // 読めない間はサーバーが断る（書かない）。控えには入っているので、読めるようになれば次の保存で届く
            if (e instanceof StoreUnreadableError) setStoreError(e.message);
          },
        ),
  );
  return remoteSaving;
}

/**
 * 別の機器で、このプロジェクトが後から保存されたか（ファイルの版が、この画面が最後に読んだ・書いた版と違う）。
 * 書きかけの保存が届くのを待ってから見る（自分の保存の返事を待たずに見ると、自分の分を「別の機器」と取り違える）。
 * 届かないときは false
 */
export async function remoteChanged(): Promise<boolean> {
  if (!remote || conflicted) return false;
  await remoteSaving;
  if (remoteTimer !== undefined) return false;
  try {
    const { updated } = (await (await api(`/${index.current}/updated`)).json()) as { updated: number };
    // 版の無い古いファイルは比べない（ずっと「違う」になって読み直し続けないように）
    if (typeof updated !== 'number') return false;
    // 見に行っている間に始まった自分の保存が終わるのを待ってから比べる
    await remoteSaving;
    return updated !== remoteBase && !sentVersions.includes(updated);
  } catch {
    return false;
  }
}

/**
 * 保存する。再生中など頻繁に呼ばれても、控えは 0.3 秒・ファイルは 3 秒に 1 回だけ書く。
 * now=true ならすぐ書く（一時停止・切り替え・閉じるとき）
 */
export function saveState(s: AppState, now = false) {
  pending = s;
  if (now) {
    writeLocalNow();
    void writeRemoteNow();
    return;
  }
  localTimer ??= setTimeout(writeLocalNow, LOCAL_EVERY);
  if (remote) remoteTimer ??= setTimeout(() => void writeRemoteNow(), REMOTE_EVERY);
}

/** 書きかけの保存を終わらせる（ページを読み直す前に待つ） */
export async function flushSave(): Promise<void> {
  writeLocalNow();
  await writeRemoteNow();
}

// ---- プロジェクトの操作（どれも終わったらページを読み直す前提） ----

/** 新しいプロジェクトを作って切り替える。state を渡すとその内容で始める */
export async function createProject(name: string, state: AppState | null = null, folder?: string): Promise<string> {
  const id = crypto.randomUUID();
  const updated = Date.now();
  write(projectKey(id), { updated, state } satisfies LocalCopy);
  if (remote) await api(`/${id}`, 'PUT', { name, state, updated, folder });
  index.list.push({ id, name, updated, ...(folder ? { folder } : {}) });
  index.current = id;
  await putIndex();
  return id;
}

export async function switchProject(id: string) {
  if (!index.list.some((p) => p.id === id)) return;
  index.current = id;
  await putIndex();
}

export async function renameProject(id: string, name: string) {
  const p = index.list.find((x) => x.id === id);
  if (p) p.name = name;
  write(INDEX_KEY, index);
  if (remote) await api(`/${id}/rename`, 'PUT', { name });
}

/** プロジェクトを入れるフォルダを決める（空なら、フォルダから出す）。保存先のフォルダでも、ファイルをそのフォルダへ移す */
/** プロジェクトの並びを変える（左上の一覧。index.json の order に保存） */
export async function moveProjectBefore(id: string, to: string, after: boolean) {
  const p = index.list.find((x) => x.id === id);
  if (!p || id === to) return;
  const rest = index.list.filter((x) => x.id !== id);
  const at = rest.findIndex((x) => x.id === to);
  if (at < 0) return;
  rest.splice(at + (after ? 1 : 0), 0, p);
  index.list = rest;
  await putIndex();
}

export async function setProjectFolder(id: string, folder: string) {
  const p = index.list.find((x) => x.id === id);
  if (!p) return;
  let f = folder
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');
  // サーバーはファイル名に使えない文字を直すので、その結果に合わせる
  if (remote) f = ((await (await api(`/${id}/folder`, 'PUT', { folder: f })).json()) as { folder: string }).folder;
  if (f) {
    p.folder = f;
    index.folders = [...new Set([...(index.folders ?? []), f])];
  } else delete p.folder;
  await putIndex();
}

const cleanFolder = (folder: string) =>
  folder
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');

/** 空のものも含めたフォルダの一覧（プロジェクトの入っているフォルダと、その親も入れる） */
export function listFolders(): string[] {
  const set = new Set(index.folders ?? []);
  for (const p of index.list) {
    const parts = (p.folder ?? '').split('/').filter(Boolean);
    parts.forEach((_, i) => set.add(parts.slice(0, i + 1).join('/')));
  }
  return [...set];
}

/** フォルダを作る（空のまま置いておける） */
export async function createFolder(folder: string): Promise<string> {
  let f = cleanFolder(folder);
  if (!f) throw new Error('フォルダの名前を入れてください');
  if (remote) f = ((await (await api('/folders', 'POST', { path: f })).json()) as { path: string }).path;
  index.folders = [...new Set([...(index.folders ?? []), f])];
  write(INDEX_KEY, index);
  return f;
}

/** フォルダの名前を変える・動かす（中のフォルダ・プロジェクトごと） */
export async function renameFolder(from: string, to: string): Promise<string> {
  let b = cleanFolder(to);
  if (!b) throw new Error('フォルダの名前を入れてください');
  if (remote) {
    const res = await fetch('/api/projects/folders', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: b }) });
    const data = (await res.json()) as { path?: string; error?: string };
    if (!res.ok) throw new Error(data.error ?? `フォルダの名前を変えられませんでした（${res.status}）`);
    b = data.path!;
  }
  const move = (f: string) => (f === from ? b : f.startsWith(`${from}/`) ? b + f.slice(from.length) : f);
  index.folders = (index.folders ?? []).map(move);
  for (const p of index.list) if (p.folder) p.folder = move(p.folder);
  await putIndex();
  return b;
}

/** 空のフォルダを消す */
export async function deleteFolder(folder: string) {
  if (index.list.some((p) => p.folder === folder || p.folder?.startsWith(`${folder}/`))) throw new Error('プロジェクトが入っているフォルダは消せません');
  if (remote) {
    const res = await fetch(`/api/projects/folders?path=${encodeURIComponent(folder)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? 'フォルダを消せませんでした');
  }
  index.folders = (index.folders ?? []).filter((f) => f !== folder && !f.startsWith(`${folder}/`));
  write(INDEX_KEY, index);
}

/** 消して、残りの最初のプロジェクトに切り替える。最後の 1 つは消せない */
export async function deleteProject(id: string): Promise<boolean> {
  if (index.list.length <= 1) return false;
  index.list = index.list.filter((p) => p.id !== id);
  if (index.current === id) index.current = index.list[0].id;
  localStorage.removeItem(projectKey(id));
  if (remote) await api(`/${id}`, 'DELETE');
  await putIndex();
  return true;
}

export function exportProject(name: string, state: AppState): string {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, name, updated: Date.now(), state });
}

/** 書き出したファイルを読み込んで、新しいプロジェクトとして切り替える */
export async function importProject(json: string): Promise<string> {
  const data = JSON.parse(json) as { format?: string; name?: string; state?: AppState };
  if (data.format !== FILE_FORMAT || !data.state || data.state.version !== 1) throw new Error('FX Practice のプロジェクトファイルではありません');
  return createProject(data.name ?? '読み込んだプロジェクト', data.state);
}
