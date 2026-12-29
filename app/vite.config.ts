import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // CSP가 data: 주소를 막으므로 글꼴을 CSS 안에 넣지 않는다
  build: { target: 'chrome111', assetsInlineLimit: 0 },
});
