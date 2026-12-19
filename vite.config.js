import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onRequestGet as nutritionUpdates } from './functions/api/nutrition-updates.js';
import { APP_ICON_PNG_BASE64 } from './scripts/app-icon.js';

// 앱 아이콘 PNG는 scripts/app-icon.js의 base64 원본에서 빌드 때 생성한다.
// public/의 옛 PNG를 덮어써서 배포본(dist)에 새 아이콘이 들어가게 한다.
function appIcons() {
  let outDir = 'dist';
  return {
    name: 'app-icons',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const png = Buffer.from(APP_ICON_PNG_BASE64, 'base64');
      mkdirSync(outDir, { recursive: true });
      for (const name of ['icon-512.png', 'icon-192.png', 'apple-touch-icon.png', 'maskable-icon-512.png']) {
        writeFileSync(join(outDir, name), png);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), appIcons(), {
    name: 'local-nutrition-updates',
    configureServer(server) {
      server.middlewares.use('/api/nutrition-updates', async (req, res) => {
        try {
          const response = await nutritionUpdates({ request: new Request('http://localhost/api/nutrition-updates') });
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(await response.text());
        } catch { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '자료 연결 실패' })); }
      });
    },
  }],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
});
