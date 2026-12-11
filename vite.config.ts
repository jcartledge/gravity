import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the build works under a GitHub Pages project path (/gravity/).
  base: './',
  build: { chunkSizeWarningLimit: 1000 },
});
