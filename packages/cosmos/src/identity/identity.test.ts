import { expect, test } from 'vite-plus/test'

import { InvalidProfileError } from '../errors/exports.js'
import * as Identity from './exports.js'

const aliceEvmChecksumAddress = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'

test('exposes the standard 10 Anvil identity presets without leaking mnemonic material', () => {
  expect(Identity.presets).toHaveLength(10)
  expect(Identity.presets.map((preset) => preset.id)).toEqual([
    'alice',
    'bob',
    'charlie',
    'dave',
    'eve',
    'frank',
    'grace',
    'heidi',
    'ivan',
    'judy',
  ])
  expect(Identity.alice).toEqual({
    id: 'alice',
    index: 0,
    name: 'Alice',
    source: 'anvil',
  })
  expect(JSON.stringify(Identity.presets)).not.toContain('test test')
})

test('derives deterministic secp256k1 and ethsecp256k1 Cosmos addresses', () => {
  const cosmosAccount = Identity.derive(Identity.alice, {
    bech32Prefix: 'cosmos',
  })
  expect(cosmosAccount.bech32Address).toBe(
    'cosmos15yk64u7zc9g9k2yr2wmzeva5qgwxps6yxj00e7',
  )
  expect(cosmosAccount.algo).toBe('secp256k1')
  expect(cosmosAccount.coinType).toBe(118)
  expect(cosmosAccount.pubKeyType).toBe('tendermint/PubKeySecp256k1')
  expect(cosmosAccount.ethereumHexAddress).toBeUndefined()
  expect(cosmosAccount.pubKey).toHaveLength(33)

  expect(Identity.address(Identity.alice, { bech32Prefix: 'osmo' })).toBe(
    'osmo15yk64u7zc9g9k2yr2wmzeva5qgwxps6ywful0v',
  )

  const xplaFromAlgo = Identity.derive(Identity.alice, {
    algo: 'ethsecp256k1',
    bech32Prefix: 'xpla',
  })
  expect(xplaFromAlgo.coinType).toBe(60)
  expect(xplaFromAlgo.algo).toBe('ethsecp256k1')
  expect(xplaFromAlgo.pubKeyType).toBe('os/PubKeyEthSecp256k1')
  expect(xplaFromAlgo.bech32Address).toBe('xpla17w0adeg64ky0daxwd2ugyuneellmjgnxa6rwqn')
  expect(xplaFromAlgo.ethereumHexAddress).toBe(aliceEvmChecksumAddress)

  const xplaFromCoinType = Identity.derive(Identity.alice, {
    bech32Prefix: 'xpla',
    coinType: 60,
  })
  expect(xplaFromCoinType.algo).toBe('ethsecp256k1')
  expect(xplaFromCoinType.bech32Address).toBe(xplaFromAlgo.bech32Address)
})

test('supports explicit coinType and algo overrides', () => {
  const ethWith118 = Identity.derive(Identity.bob, {
    algo: 'ethsecp256k1',
    bech32Prefix: 'inj',
    coinType: 118,
  })
  expect(ethWith118.algo).toBe('ethsecp256k1')
  expect(ethWith118.coinType).toBe(118)
  expect(ethWith118.path).toBe("m/44'/118'/0'/0/1")
  expect(ethWith118.ethereumHexAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)

  const secpWith60 = Identity.derive(Identity.bob, {
    algo: 'secp256k1',
    bech32Prefix: 'fetch',
    coinType: 60,
  })
  expect(secpWith60.algo).toBe('secp256k1')
  expect(secpWith60.coinType).toBe(60)
  expect(secpWith60.path).toBe("m/44'/60'/0'/0/1")
  expect(secpWith60.ethereumHexAddress).toBeUndefined()
  expect(secpWith60.bech32Address).not.toBe(
    Identity.address(Identity.bob, { bech32Prefix: 'fetch', coinType: 60 }),
  )
})

test('rejects forged presets, invalid Bech32 prefixes, and invalid coin types', () => {
  expect(() =>
    Identity.derive(
      { id: 'mallory', index: 0, name: 'Mallory', source: 'anvil' },
      { bech32Prefix: 'cosmos' },
    ),
  ).toThrow(InvalidProfileError)

  expect(() => Identity.derive(Identity.alice, { bech32Prefix: 'COSMOS' })).toThrow(
    InvalidProfileError,
  )

  expect(() => Identity.derive(Identity.alice, { bech32Prefix: '' })).toThrow(
    InvalidProfileError,
  )

  const maxPrefix = 'a'.repeat(51)
  expect(Identity.address(Identity.alice, { bech32Prefix: maxPrefix })).toHaveLength(90)

  expect(() => Identity.derive(Identity.alice, { bech32Prefix: 'a'.repeat(52) })).toThrow(
    InvalidProfileError,
  )

  expect(() =>
    Identity.derive(Identity.alice, { bech32Prefix: 'cosmos', coinType: -1 }),
  ).toThrow(InvalidProfileError)

  expect(() =>
    Identity.derive(Identity.alice, {
      bech32Prefix: 'cosmos',
      coinType: 0x80000000,
    }),
  ).toThrow(InvalidProfileError)
})
