import { defineLibrary } from '@oallet/config/pack'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: defineLibrary({
    entry: {
      core: 'src/core.ts',
      cosmos: 'src/cosmos.ts',
      evm: 'src/evm.ts',
      playwright: 'src/playwright.ts',
      solana: 'src/solana.ts',
      walletconnect: 'src/walletconnect.ts',
    },
  }),
})
