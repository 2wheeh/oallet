import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: {
    printWidth: 90,
    singleQuote: true,
    semi: false,
    sortPackageJson: false,
    ignorePatterns: [
      'pnpm-lock.yaml',
      '**/CHANGELOG.md',
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'tests/delightkit/vendor/**',
    ],
  },
  lint: {
    ignorePatterns: [
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'tests/delightkit/vendor/**',
      'tests/packed-consumer/**',
    ],
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
})
