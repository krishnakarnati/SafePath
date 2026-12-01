import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { checkDeployEnv } from './deployEnv.ts'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // Render sets RENDER=true while it builds; local and CI builds skip the check.
  if (command === 'build' && process.env.RENDER === 'true') checkDeployEnv(loadEnv(mode, process.cwd()))
  return {
    plugins: [react(), tailwindcss()],
    define: {
      'import.meta.env.VITE_CANONICAL_ORIGIN': JSON.stringify(loadEnv(mode, process.cwd()).VITE_CANONICAL_ORIGIN ?? ''),
    },
    build: {
      // deck.gl + luma.gl are large; keep them in their own long-cached vendor chunk.
      chunkSizeWarningLimit: 1200,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'deckgl', test: /node_modules[\\/]@(deck\.gl|luma\.gl|loaders\.gl|math\.gl|probe\.gl)[\\/]/ },
              { name: 'vendor', test: /node_modules[\\/]/ },
            ],
          },
        },
      },
    },
  }
})
