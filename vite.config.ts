import { defineConfig } from 'vite';
import { mt4Bars } from './server/mt4Bars.ts';
import { nodeWatch } from './server/nodeWatch.ts';
import { pageLoadLog } from './server/pageLoadLog.ts';
import { projectStore } from './server/projectStore.ts';

export default defineConfig({
  plugins: [projectStore(), mt4Bars(), nodeWatch(), pageLoadLog()],
  // iPad などから Tailscale（tailscale serve → https://rs-mini.<tailnet>.ts.net）で開くため。
  // サーバー自体は今までどおり Mac mini の中（localhost）だけで待ち、Tailscale が中継する
  // host を決めないと、起動したときによって [::1] か 127.0.0.1 のどちらかになり、中継先と食い違う（2026-11-30）
  // ファイルを書き換えても、開いている画面を自動で読み直さない。Claude がコードを直している間に、
  // チャートを見ていた画面が勝手に読み直された（2026-12-08）。変更は ⌘R で読み直したときに入る。
  // hmr: false だけでは画面とサーバーのつなぎ（WebSocket）が残り、それが切れると vite の画面側が
  // 「サーバーが起動し直した」とみなして読み直した（ライブを切っていても検証中に起きた）。ws: false でつなぎごと無くす
  server: { host: '127.0.0.1', allowedHosts: ['.ts.net'], hmr: false, ws: false },
});
