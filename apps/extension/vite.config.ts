import { defineConfig } from 'vite';

// public/manifest.json is copied into dist verbatim, so the manifest's file names are fixed here.
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Extension pages load only their own modules; no modulepreload polyfill.
    modulePreload: { polyfill: false },
    rolldownOptions: {
      input: { background: 'src/background.ts', panel: 'panel.html' },
      // Unhashed names: the manifest loads background.js as a module service worker, which
      // cannot use dynamic import().
      output: { entryFileNames: '[name].js' },
    },
  },
});
