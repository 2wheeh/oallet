import { defineLibrary } from '@oallet/config/pack'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: [
    defineLibrary({
      name: 'library',
      // Browser.attach reads the packaged runtime with node:fs/promises.
      platform: 'node',
    }),
    {
      name: 'browser',
      clean: false,
      copy: [
        { from: 'node_modules/mipd/LICENSE', rename: 'mipd.LICENSE' },
        { from: 'node_modules/uuid/LICENSE.md', rename: 'uuid.LICENSE.md' },
      ],
      deps: { alwaysBundle: ['mipd', 'uuid'], onlyBundle: ['mipd', 'uuid'] },
      dts: false,
      entry: { runtime: 'src/browser/runtime.ts' },
      failOnWarn: 'ci-only',
      format: 'iife',
      // Browser.attach calls this export inside its init-script wrapper.
      globalName: 'oalletRuntime',
      outDir: 'dist/browser',
      platform: 'browser',
      target: 'es2022',
    },
  ],
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'] } },
})
