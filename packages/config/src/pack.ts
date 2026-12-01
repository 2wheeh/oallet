import type { PackUserConfig } from 'vite-plus/pack'

export function defineLibrary(options: PackUserConfig = {}): PackUserConfig {
  return {
    attw: { level: 'error', profile: 'esm-only' },
    clean: true,
    dts: true,
    entry: ['src/index.ts'],
    failOnWarn: 'ci-only',
    fixedExtension: false,
    format: ['esm'],
    platform: 'neutral',
    publint: { strict: true },
    sourcemap: true,
    target: 'es2022',
    unbundle: true,
    ...options,
  }
}
