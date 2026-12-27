import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: [{ find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }], dedupe: ['react', 'react-dom'] },
  build: { outDir: 'dist-try', minify: false, rollupOptions: { input: fileURLToPath(new URL('./try.html', import.meta.url)) } },
})
