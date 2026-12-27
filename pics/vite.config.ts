import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
const f = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineConfig({
  root: f('..'), base: '/', cacheDir: f('./cache'), plugins: [react(), tailwindcss()],
  resolve: { alias: [
    { find: '@/lib/conversations-context', replacement: f('./ctx.tsx') },
    { find: '@/lib/iii-client', replacement: f('./client.ts') },
    { find: '@', replacement: f('../src') },
  ], dedupe: ['react', 'react-dom', '@tanstack/react-query'] },
  build: { outDir: f('./dist'), emptyOutDir: true, minify: false, target: 'esnext', rollupOptions: { input: f('./index.html') } },
})
