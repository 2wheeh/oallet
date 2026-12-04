import { expect, test } from 'vite-plus/test'

import * as exports from './exports.js'

test('exports the public Cosmos namespaces', () => {
  expect(Object.keys(exports).sort()).toEqual([
    'Connection',
    'Errors',
    'Identity',
    'Profile',
    'Signing',
    'Wallet',
  ])
})
