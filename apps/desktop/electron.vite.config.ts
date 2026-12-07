import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {},
  preload: {
    build: {
      externalizeDeps: {
        exclude: ['@clipopo/shared', 'zod'],
      },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
