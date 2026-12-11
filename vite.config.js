import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages serves the app under /diagramboxes-flow/
  base: '/diagramboxes-flow/',
  build: { target: 'es2022' },
});
