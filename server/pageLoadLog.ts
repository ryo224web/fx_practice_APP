// 画面が読み込まれた・画面が自分で読み直したときに、記録（~/Library/Logs/fx-practice.log）へ時刻を出す。
// 「勝手に読み直された」ときに、いつ・なぜかを後から確かめるため（2026-12-08）
import type { Plugin } from 'vite';

const stamp = () => new Date().toLocaleTimeString('ja-JP', { hour12: false });

export function pageLoadLog(): Plugin {
  return {
    name: 'fxp-page-load-log',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (req.method === 'GET' && (url === '/' || url.startsWith('/?') || url.startsWith('/index.html'))) {
          console.log(`${stamp()} [fxp] 画面を読み込みました（${String(req.headers['user-agent'] ?? '').includes('iPad') ? 'iPad' : 'Mac'}）`);
        }
        if (req.method === 'POST' && url === '/api/reload-reason') {
          let body = '';
          req.on('data', (c: Buffer) => (body += c.toString().slice(0, 200)));
          req.on('end', () => {
            console.log(`${stamp()} [fxp] 画面が読み直します: ${body.slice(0, 200)}`);
            res.statusCode = 204;
            res.end();
          });
          return;
        }
        next();
      });
    },
  };
}
