import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  envDir: '..',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 4174, strictPort: true },
})
