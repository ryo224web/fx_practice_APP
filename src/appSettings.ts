// 全部のプロジェクトで共通の設定（今はキーボードのショートカットだけ）。
// 保存先は開発サーバー（Dropbox の settings.json。server/projectStore.ts）なので、どの Mac でも同じ。
// 届かなければブラウザの中の控えを使う。

import type { RciMonitorConfig } from './ui/rciMonitor';
import type { NoteBook, NoteItem } from './ui/quickNotes';
import type { LossReason } from './trade/lossReasons';
import type { RciZoneConfig } from './chart/rciZone';

export interface AppSettings {
  /** キーボードのショートカット（働き → キー。無ければ初期値。src/ui/keys.ts） */
  keymap?: Record<string, string[]>;
  /** アラートを LINE にも送る（server/line.ts） */
  lineAlert?: boolean;
  /** スクショ（📷）で撮る時間足 */
  shotTfs?: string[];
  /** 簡易メモ（ツールバーの「📝 メモ」。階層つきの箇条書き） */
  /** 以前の 1 枚だけの簡易メモ（2026-10-30 から notebook。読むだけ） */
  quickNotes?: NoteItem[];
  /** 簡易メモ（フォルダとメモ） */
  notebook?: NoteBook;
  /** 図形のマグネット（足の始値・高値・安値・終値に吸い付ける）を入れているか */
  magnet?: boolean;
  /** 図形の色を変えるときに右上の欄に並べる色 */
  palette?: string[];
  /** お気に入り（★）にしたプロジェクトの ID。左上の一覧の右側に並べる（付けた順） */
  favorites?: string[];
  /** ツールバーの銘柄の一覧の並び */
  symbolOrder?: string[];
  /** ツールバーの銘柄の一覧の右の列に置いた銘柄（並びは symbolOrder） */
  symbolRight?: string[];
  /** 図形の太さ・線の種類の欄の場所（チャートの右端・上端からの距離。px） */
  styleBarPos?: { right: number; top: number };
  /** 敗因・勝因の札を付ける欄の大きさ（右下の角で変える） */
  tagPickerSize?: { w: number; h: number } | null;
  /** ライブの残り時間の場所（チャートの右端・上端からの距離。px）と文字の大きさ */
  countdown?: { right: number; top: number; size: number };
  /** 行のダブルクリックで指定した取引を、リスクリワードの形（建値・S/L・T/P）でも見せるか。無ければ見せる */
  tradeRR?: boolean;
  /**
   * 成績タブで数える取引のエントリー時刻（表示の時刻帯の時。from 以上 to 未満。from > to なら日をまたぐ。無ければ全部）。
   * 検証は時間に関係なくして（場面を多く見て目を鍛える）、本番でエントリーできる時間の成績も見るため
   */
  statsHours?: { from: number; to: number };
  /** RCI の 0 付近を背景で知らせる（決めた時間足の RCI が ±level の内側の時間を、全部のチャートで塗る。src/chart/rciZone.ts） */
  rciZone?: RciZoneConfig;
  /** RCI の向きのモニター（M1〜D1 の向きがそろったら ON。src/ui/rciMonitor.ts） */
  rciMonitor?: RciMonitorConfig;
  /** 敗因の一覧（成績タブの「敗因別」。src/trade/lossReasons.ts） */
  lossReasons?: LossReason[];
  /** 勝因の一覧（勝った取引に付ける。成績タブの「勝因別」） */
  winReasons?: LossReason[];
  /** 取引に付けた敗因の札（キーは main.ts の tagKeyOf。値は敗因の ID） */
  tradeTags?: Record<string, string[]>;
}

const LOCAL_KEY = 'fx-practice-settings';

function readLocal(): AppSettings {
  try {
    return (JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null') as AppSettings | null) ?? {};
  } catch {
    return {};
  }
}

function writeLocal(v: AppSettings) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(v));
  } catch {
    // 入らなくても、サーバーに届いていれば困らない
  }
}

export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(String(res.status));
    const v = (await res.json()) as AppSettings;
    writeLocal(v);
    return v;
  } catch {
    return readLocal();
  }
}

/** 渡した項目だけ書き換える */
export async function saveAppSettings(patch: AppSettings): Promise<void> {
  writeLocal({ ...readLocal(), ...patch });
  try {
    await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
  } catch {
    // 次に保存したときに届けばよい（控えはブラウザに入っている）
  }
}
