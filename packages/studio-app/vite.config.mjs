import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], base: './', build: { target: 'es2022', outDir: 'dist' },
  server: { host: '127.0.0.1', proxy: { '/v1': 'http://127.0.0.1:17890', '/health': 'http://127.0.0.1:17890' } } });
