import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isApp = process.env.BUILD_TARGET === 'app';

export default defineConfig({
  plugins: [viteSingleFile()],
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: ['.'],
    },
  },
  build: {
    target: 'es2022',
    outDir: isApp ? 'dist/app' : 'dist',
    emptyOutDir: isApp,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 1200,
    ...(isApp
      ? {
          rollupOptions: {
            input: 'app.html',
          },
        }
      : {}),
  },
});
