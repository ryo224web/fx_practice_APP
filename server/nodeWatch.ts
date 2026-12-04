// node が入れ替わったら（brew upgrade node など）サーバーを終わらせる（2026-12-04）。
//
// Mac は「Dropbox を読む」「接続を受け付ける」の許可を node のプログラムごとに覚える。動いている間に node が入れ替わると、
// 確認の画面が出ないまま保存先を読めなくなり、T580 からの価格も届かなくなった（2026-12-03）。
// FX Practice のアプリから起動したとき（FXP_RESTART_ON_NODE_CHANGE=1）だけ、終わったあとアプリが新しい node で起動し直すので、
// 確認の画面がその場で出る。npm run dev などで動かしているときは終わらせず、記録に出すだけ。
import { existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

/** アプリはこの終わり方を見て起動し直す */
export const NODE_CHANGED_EXIT = 75;
const CHECK_MS = 60_000;

/** PATH の上で今の node が指すプログラム（見つからなければ null） */
function pathNode(): string | null {
  try {
    const p = execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8', timeout: 5000 }).trim();
    return p ? realpathSync(p) : null;
  } catch {
    return null;
  }
}

/** 動いている node が無くなった・PATH の node が別のものに変わったら、その理由 */
export function nodeChanged(exec: string, startPath: string | null, nowPath: string | null): string | null {
  if (!existsSync(exec)) return `${exec} が無くなりました`;
  // 起動したときに PATH の node と同じだったときだけ比べる（別の node で動かしているときは見ない）
  if (startPath === exec && nowPath && nowPath !== exec) return `node が ${exec} から ${nowPath} に変わりました`;
  return null;
}

export function nodeWatch(): Plugin {
  return {
    name: 'fxp-node-watch',
    apply: 'serve',
    configureServer() {
      // server/ を変えて vite が設定を読み直しても、見張りは 1 つだけ
      const g = globalThis as { __fxpNodeWatch?: ReturnType<typeof setInterval> };
      if (g.__fxpNodeWatch) return;
      let exec = process.execPath;
      try {
        exec = realpathSync(exec);
      } catch {
        /* そのまま */
      }
      const startPath = pathNode();
      const restart = process.env.FXP_RESTART_ON_NODE_CHANGE === '1';
      let warned = false;
      g.__fxpNodeWatch = setInterval(() => {
        const why = nodeChanged(exec, startPath, pathNode());
        if (!why) return;
        if (!restart) {
          if (!warned) console.warn(`[fxp] ${why}。サーバーを起動し直してください（Mac の許可が外れていることがあります）`);
          warned = true;
          return;
        }
        console.warn(`[fxp] ${why}。新しい node で起動し直すため終わります`);
        process.exit(NODE_CHANGED_EXIT);
      }, CHECK_MS);
      g.__fxpNodeWatch.unref?.();
    },
  };
}
