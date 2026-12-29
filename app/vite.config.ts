import react from '@vitejs/plugin-react';
import { createReadStream, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** PlantUML이 `!theme`, 아이콘, 이모지를 만났을 때 화면과 같은 위치에서 찾는 파일 */
const companions = (): Plugin => {
  const names = ['themes.js', 'openiconic.js', 'emoji.js'], path = (n: string) => new URL(`node_modules/@plantuml/core/${n}`, import.meta.url);
  return {
    name: 'plantuml-companions',
    configureServer: (s) => void s.middlewares.use((req, res, next) => {
      const n = names.find((x) => req.url === `/${x}`);
      if (!n) return next();
      res.setHeader('content-type', 'text/javascript');
      createReadStream(path(n)).pipe(res);
    }),
    generateBundle() { for (const n of names) this.emitFile({ type: 'asset', fileName: n, source: readFileSync(path(n)) }); },
  };
};

export default defineConfig({
  plugins: [react(), companions()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // CSP가 data: 주소를 막으므로 글꼴을 CSS 안에 넣지 않는다
  build: { target: 'chrome111', assetsInlineLimit: 0 },
});
