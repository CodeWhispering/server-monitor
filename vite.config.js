import { defineConfig } from 'vite';

// Em desenvolvimento e no preview, /api vai para o servidor de métricas (porta 3002).
// O fluxo SSE precisa passar sem buffer pelo proxy.
const proxy = { '/api': { target: 'http://127.0.0.1:3002', changeOrigin: false } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
});
