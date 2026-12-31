import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative URLs, so the build works from any GitHub Pages sub-path.
  base: './',
  build: { target: 'es2022', assetsInlineLimit: 2048 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  test: { include: ['tests/unit/**/*.test.ts'] },
});
