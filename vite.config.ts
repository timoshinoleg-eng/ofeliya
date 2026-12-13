import { defineConfig } from 'vite';

// base './' — относительные пути, чтобы билд работал на любом HTTPS-хостинге
// (VK Cloud / Yandex Cloud / GitHub Pages), как требует платформа мини-приложений MAX.
export default defineConfig(({ command }) => ({
  // Use the full pre-minified UMD from the same pinned Phaser package in builds.
  // Restrict the alias to the bare runtime import; dev and subpaths stay unchanged.
  resolve: {
    alias: command === 'build' ? [{ find: /^phaser$/, replacement: 'phaser/dist/phaser.min.js' }] : [],
  },
  base: './',
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/[/\\]node_modules[/\\]phaser[/\\]/.test(id)) return 'vendor-phaser';
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 1500,
  },
  server: {
    host: true,
  },
  // Render QA serves the production bundle through `vite preview`.
  // Vite 6 blocks unknown Host headers by default, so allow only the dedicated
  // Strain Zero QA hostname instead of disabling host validation globally.
  preview: {
    allowedHosts: ['ofeliya-strain-zero-main-qa.onrender.com'],
  },
}));
