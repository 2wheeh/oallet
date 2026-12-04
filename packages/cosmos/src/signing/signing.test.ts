import { expect, test } from 'vite-plus/test'

import { SigningError } from '../errors/exports.js'
import * as Identity from '../identity/exports.js'
import * as Signing from './exports.js'

test('encodes cosmos.tx.v1beta1.SignDoc into canonical proto3 bytes', () => {
  const bytes = Signing.encodeDirectSignDoc({
    accountNumber: '42',
    authInfoBytes: 'AQI=',
    bodyBytes: 'AwQ=',
    chainId: 'osmosis-1',
  })

  expect(Array.from(bytes)).toEqual([
    // field 1 (bodyBytes): [0x03, 0x04]
    0x0a,
    0x02,
    0x03,
    0x04,
    // field 2 (authInfoBytes): [0x01, 0x02]
    0x12,
    0x02,
    0x01,
    0x02,
    // field 3 (chainId): "osmosis-1"
    0x1a,
    0x09,
    ...new TextEncoder().encode('osmosis-1'),
    // field 4 (accountNumber): 42
    0x20,
    0x2a,
  ])

  const zeroFields = Signing.encodeDirectSignDoc({
    accountNumber: '0',
    authInfoBytes: '',
    bodyBytes: '',
    chainId: '',
  })
  expect(Array.from(zeroFields)).toEqual([])

  const largeAccountNumber = Signing.encodeDirectSignDoc({
    accountNumber: '18446744073709551615',
    authInfoBytes: '',
    bodyBytes: '',
    chainId: 'x',
  })
  expect(Array.from(largeAccountNumber)).toEqual([
    0x1a, 0x01, 0x78, 0x20, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01,
  ])

  expect(() =>
    Signing.encodeDirectSignDoc({
      accountNumber: '-1',
      authInfoBytes: '',
      bodyBytes: '',
      chainId: 'osmosis-1',
    }),
  ).toThrow(SigningError)

  expect(() =>
    Signing.encodeDirectSignDoc({
      accountNumber: '1',
      authInfoBytes: 'not-base64!',
      bodyBytes: '',
      chainId: 'osmosis-1',
    }),
  ).toThrow(SigningError)
})

test('serializes Amino StdSignDoc with UTF-16 sorted keys and Go HTML escaping', () => {
  const bytes = Signing.serializeAminoSignDoc({
    sequence: '7',
    msgs: [
      {
        value: { z: '<script>', a: 'foo&bar>baz', B: 'upper-before-lower' },
        type: 'cosmos-sdk/MsgSend',
      },
    ],
    memo: 'a<b>c&d',
    fee: { gas: '200000', amount: [{ denom: 'uosmo', amount: '5000' }] },
    chain_id: 'osmosis-1',
    account_number: '12',
  })

  expect(new TextDecoder().decode(bytes)).toBe(
    '{"account_number":"12","chain_id":"osmosis-1","fee":{"amount":[{"amount":"5000","denom":"uosmo"}],"gas":"200000"},"memo":"a\\u003cb\\u003ec\\u0026d","msgs":[{"type":"cosmos-sdk/MsgSend","value":{"B":"upper-before-lower","a":"foo\\u0026bar\\u003ebaz","z":"\\u003cscript\\u003e"}}],"sequence":"7"}',
  )
})

test('signs and verifies Direct SignDocs for both secp256k1 and ethsecp256k1', () => {
  const signDoc: Signing.DirectSignDoc = {
    accountNumber: '7',
    authInfoBytes: 'ChIKEgoKBXV4cGxhEgUxMDAwMBCA2gM=',
    bodyBytes: 'Cg0KC2Nvc21vcy50eC52MRIIdGVzdG1zZw==',
    chainId: 'dimension_37-1',
  }

  const secpAccount = Identity.derive(Identity.alice, {
    bech32Prefix: 'osmo',
  })
  const secpSig = Signing.signDirect(secpAccount, signDoc)
  expect(secpSig.signature.pub_key.type).toBe('tendermint/PubKeySecp256k1')
  expect(Signing.verifyDirectSignature(signDoc, secpSig.signature, 'secp256k1')).toBe(
    true,
  )
  expect(Signing.verifyDirectSignature(signDoc, secpSig.signature, 'ethsecp256k1')).toBe(
    false,
  )

  const ethAccount = Identity.derive(Identity.alice, {
    algo: 'ethsecp256k1',
    bech32Prefix: 'xpla',
  })
  const ethSig = Signing.signDirect(ethAccount, signDoc)
  expect(ethSig.signature.pub_key.type).toBe('os/PubKeyEthSecp256k1')
  expect(Signing.verifyDirectSignature(signDoc, ethSig.signature, 'ethsecp256k1')).toBe(
    true,
  )
  expect(Signing.verifyDirectSignature(signDoc, ethSig.signature, 'secp256k1')).toBe(
    false,
  )
  expect(
    Signing.verifyDirectSignature(
      { ...signDoc, accountNumber: '8' },
      ethSig.signature,
      'ethsecp256k1',
    ),
  ).toBe(false)
})

test('signs and verifies Amino StdSignDocs identically regardless of key order', () => {
  const docA: Signing.StdSignDoc = {
    account_number: '3',
    chain_id: 'dimension_37-1',
    fee: { amount: [{ amount: '1000', denom: 'axpla' }], gas: '100000' },
    memo: 'swap',
    msgs: [{ type: 'wasm/MsgExecuteContract', value: { b: 2, a: 1 } }],
    sequence: '9',
  }
  const docB: Signing.StdSignDoc = {
    memo: 'swap',
    sequence: '9',
    msgs: [{ value: { a: 1, b: 2 }, type: 'wasm/MsgExecuteContract' }],
    chain_id: 'dimension_37-1',
    fee: { gas: '100000', amount: [{ denom: 'axpla', amount: '1000' }] },
    account_number: '3',
  }

  const ethAccount = Identity.derive(Identity.alice, {
    algo: 'ethsecp256k1',
    bech32Prefix: 'xpla',
  })
  const sigA = Signing.signAmino(ethAccount, docA)
  const sigB = Signing.signAmino(ethAccount, docB)

  expect(sigA.signature).toEqual(sigB.signature)
  expect(Signing.verifyAminoSignature(docB, sigA.signature, 'ethsecp256k1')).toBe(true)
  expect(Signing.verifyAminoSignature(docA, sigA.signature, 'secp256k1')).toBe(false)
  expect(
    Signing.verifyAminoSignature(
      { ...docA, memo: 'tampered' },
      sigA.signature,
      'ethsecp256k1',
    ),
  ).toBe(false)
})
