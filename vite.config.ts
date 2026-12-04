import { defineConfig } from 'vite';
import { mt4Bars } from './server/mt4Bars.ts';
import { nodeWatch } from './server/nodeWatch.ts';
import { projectStore } from './server/projectStore.ts';

export default defineConfig({
  plugins: [projectStore(), mt4Bars(), nodeWatch()],
  // iPad などから Tailscale（tailscale serve → https://rs-mini.<tailnet>.ts.net）で開くため。
  // サーバー自体は今までどおり Mac mini の中（localhost）だけで待ち、Tailscale が中継する
  // host を決めないと、起動したときによって [::1] か 127.0.0.1 のどちらかになり、中継先と食い違う（2026-11-30）
  server: { host: '127.0.0.1', allowedHosts: ['.ts.net'] },
});
