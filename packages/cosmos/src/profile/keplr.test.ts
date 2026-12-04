import { expect, test } from 'vite-plus/test'

import { DuplicateChainError, InvalidProfileError } from '../errors/exports.js'
import * as Identity from '../identity/exports.js'
import * as Profile from './exports.js'

test('defines a serializable Cosmos profile with defaults and deterministic fingerprint', () => {
  const options: Profile.keplr.Options = {
    accounts: [Identity.alice, Identity.bob],
    chains: [
      { bech32Prefix: 'osmo', chainId: 'osmosis-1' },
      { bech32Prefix: 'xpla', chainId: 'dimension_37-1', coinType: 60 },
    ],
    id: 'cosmos-wallet',
    name: 'Cosmos Wallet',
    rdns: 'app.keplr',
  }

  const profile = Profile.keplr(options)
  const again = Profile.keplr(options)

  expect(profile.kind).toBe('cosmos:keplr')
  expect(profile.fingerprint).toBe(again.fingerprint)
  expect(profile.rdns).toBe('app.keplr')
  expect(profile.data).toEqual({
    accounts: [Identity.alice, Identity.bob],
    chains: [
      {
        algo: 'secp256k1',
        bech32Prefix: 'osmo',
        chainId: 'osmosis-1',
        coinType: 118,
      },
      {
        algo: 'ethsecp256k1',
        bech32Prefix: 'xpla',
        chainId: 'dimension_37-1',
        coinType: 60,
      },
    ],
    isNanoLedger: false,
    providerTarget: 'keplr',
  })
  expect(JSON.stringify(profile)).not.toContain('test test')
})

test('supports Cosmostation target, Ledger mode, and empty initial chain lists', () => {
  const profile = Profile.keplr({
    accounts: [Identity.alice],
    chains: [],
    id: 'cosmostation-ledger',
    isNanoLedger: true,
    name: 'Cosmostation Ledger',
    providerTarget: 'cosmostation',
  })

  expect(profile.data.chains).toEqual([])
  expect(profile.data.isNanoLedger).toBe(true)
  expect(profile.data.providerTarget).toBe('cosmostation')
})

test('rejects invalid accounts, duplicate chains, and invalid targets', () => {
  expect(() =>
    Profile.keplr({
      accounts: [],
      chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
      id: 'bad',
      name: 'Bad',
    }),
  ).toThrow(InvalidProfileError)

  expect(() =>
    Profile.keplr({
      accounts: [Identity.alice, Identity.alice],
      chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
      id: 'bad',
      name: 'Bad',
    }),
  ).toThrow(InvalidProfileError)

  expect(() =>
    Profile.keplr({
      accounts: [Identity.alice],
      chains: [
        { bech32Prefix: 'osmo', chainId: 'osmosis-1' },
        { bech32Prefix: 'osmo', chainId: 'osmosis-1' },
      ],
      id: 'bad',
      name: 'Bad',
    }),
  ).toThrow(DuplicateChainError)

  expect(() =>
    Profile.keplr({
      accounts: [Identity.alice],
      chains: [],
      id: 'bad',
      name: 'Bad',
      providerTarget: 'leap' as never,
    }),
  ).toThrow(InvalidProfileError)
})
