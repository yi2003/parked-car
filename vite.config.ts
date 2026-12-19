import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: { manualChunks: { three: ['three'], react: ['react', 'react-dom'] } },
    },
  },
  worker: { format: 'es' },
  server: { port: 5180, host: true },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 120000 },
});
