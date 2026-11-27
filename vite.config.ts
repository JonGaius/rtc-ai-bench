import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'

export default defineConfig({
  plugins: [
    react(),
    electron({
      // two entries: the main process and the inference utility process
      main: {
        entry: { main: 'electron/main.ts', inference: 'electron/inference.ts' },
        vite: { build: { rollupOptions: { external: ['onnxruntime-node'] } } },
      },
      // CommonJS preload: works with sandbox: true
      preload: { input: 'electron/preload.ts', vite: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } } },
    }),
  ],
})
