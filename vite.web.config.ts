import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The web build of the analytics report (no extension plugin).
// Paths are relative to root (src/web), so '../..' is the repo root.
export default defineConfig({
  plugins: [svelte()],
  root: 'src/web',
  envDir: '../..',
  base: '/',
  build: {
    outDir: '../../dist-web',
    emptyOutDir: true
  }
});
