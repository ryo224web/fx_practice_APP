// MT5（Funded7 など）の取引履歴。T580 の MT5 の EA（scripts/mt5/R_ExportHistoryMT5.mq5）が、口座ごとに別のファイルに書く。
// MT4（TitanFX）の履歴とは場所も名前も別。価格・1 分足は受け取らない（チャートは TitanFX のまま）。

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseMt5Account, type Mt5Account } from '../src/trade/prop.ts';

/** MT5 の MQL5/Files/fxp（このフォルダだけ Dropbox につなぐ）。環境変数 FXP_MT5_DIR で変えられる */
export const DEFAULT_MT5_DIR = '/Users/ryo/Library/CloudStorage/Dropbox/MT5/MQL5/Files/fxp';
const mt5Dir = () => process.env.FXP_MT5_DIR || DEFAULT_MT5_DIR;

/** その口座のファイル。口座番号でなければ null */
export const mt5File = (login: string, dir = mt5Dir()) => (/^\d{1,20}$/.test(login) ? path.join(dir, `fx_practice_mt5_${login}.csv`) : null);

/** EA が書いたことのある口座の一覧（新しく書いた順） */
export async function mt5Accounts(dir = mt5Dir()): Promise<Mt5Account[]> {
  const out: Mt5Account[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const login = /^fx_practice_mt5_(\d+)\.csv$/.exec(name)?.[1];
    if (!login) continue;
    const a = parseMt5Account(await readFile(path.join(dir, name), 'utf8').catch(() => ''));
    if (a?.login === login) out.push(a);
  }
  return out.sort((a, b) => b.gmt - a.gmt);
}
