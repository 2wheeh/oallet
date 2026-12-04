import { defineLibrary } from '@oallet/config/pack'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: defineLibrary(),
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'] } },
})
