import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))
export default defineConfig({
  root: at('..'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: '@/lib/conversations-context', replacement: at('./ctx.ts') },
      { find: '@/lib/iii-client', replacement: at('./client.ts') },
      { find: '@iii-workers/icons', replacement: at('../../../packages/icons/src/index.ts') },
      { find: '@', replacement: at('../src') },
    ],
  },
  server: { host: '127.0.0.1', port: 4199, strictPort: true },
})
