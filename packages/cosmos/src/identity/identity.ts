import { secp256k1 } from '@noble/curves/secp256k1.js'
import { ripemd160 } from '@noble/hashes/ripemd160.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { Identity as CoreIdentity } from '@oallet/core'
import { base64, bech32, hex } from '@scure/base'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'

import { InvalidProfileError } from '../errors/errors.js'

export type Algorithm = 'ethsecp256k1' | 'secp256k1'

export type PubKeyType = 'os/PubKeyEthSecp256k1' | 'tendermint/PubKeySecp256k1'

export type Preset = {
  readonly id: string
  readonly index: number
  readonly name: string
  readonly source: 'anvil'
}

export type DerivationOptions = {
  readonly algo?: Algorithm | undefined
  readonly bech32Prefix: string
  readonly coinType?: number | undefined
}

export type DerivedAccount = {
  readonly address: Uint8Array
  readonly algo: Algorithm
  readonly bech32Address: string
  readonly coinType: number
  readonly ethereumHexAddress?: string | undefined
  readonly id: string
  readonly index: number
  readonly name: string
  readonly path: string
  readonly privateKey: Uint8Array
  readonly pubKey: Uint8Array
  readonly pubKeyBase64: string
  readonly pubKeyType: PubKeyType
}

const bech32PrefixPattern = /^[a-z][a-z0-9]{0,50}$/
const maxCoinType = 0x7fffffff
const textEncoder = new TextEncoder()

let cachedMaster: HDKey | undefined

function masterKey() {
  cachedMaster ??= HDKey.fromMasterSeed(mnemonicToSeedSync(CoreIdentity.mnemonic))
  return cachedMaster
}

function capitalize(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

export const presets: readonly Preset[] = Object.freeze(
  CoreIdentity.names.map((id, index) =>
    Object.freeze({
      id,
      index,
      name: capitalize(id),
      source: 'anvil' as const,
    }),
  ),
)

export const [alice, bob, charlie, dave, eve, frank, grace, heidi, ivan, judy] =
  presets as [
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
    Preset,
  ]

/** Verifies that `preset` matches one of Oallet's canonical Anvil identity presets. */
export function assertPreset(preset: Preset): void {
  if (!preset || typeof preset !== 'object') {
    throw new InvalidProfileError('Cosmos identity preset must be an object')
  }
  const expected = presets[preset.index]
  if (
    !expected ||
    expected.id !== preset.id ||
    expected.name !== preset.name ||
    expected.source !== preset.source
  ) {
    throw new InvalidProfileError(`Unknown Cosmos identity preset ${preset.id}`)
  }
}

/** Validates a Bech32 human-readable address prefix. */
export function assertBech32Prefix(prefix: string): void {
  if (typeof prefix !== 'string' || !bech32PrefixPattern.test(prefix)) {
    throw new InvalidProfileError('Bech32 prefix must match /^[a-z][a-z0-9]{0,50}$/')
  }
}

/** Validates a BIP-44 coin type. */
export function assertCoinType(coinType: number): void {
  if (
    typeof coinType !== 'number' ||
    !Number.isSafeInteger(coinType) ||
    coinType < 0 ||
    coinType > maxCoinType
  ) {
    throw new InvalidProfileError('Coin type must be a non-negative 31-bit safe integer')
  }
}

/** Validates a Cosmos signing key algorithm. */
export function assertAlgorithm(algo: Algorithm): void {
  if (algo !== 'secp256k1' && algo !== 'ethsecp256k1') {
    throw new InvalidProfileError(`Unsupported Cosmos signing algorithm: ${String(algo)}`)
  }
}

/** Resolves `(coinType, algo)` defaults and validates both values. */
export function resolveChainCryptography(options: {
  readonly algo?: Algorithm | undefined
  readonly coinType?: number | undefined
}): { readonly algo: Algorithm; readonly coinType: number } {
  const coinType =
    options.coinType === undefined
      ? options.algo === 'ethsecp256k1'
        ? 60
        : 118
      : options.coinType
  assertCoinType(coinType)
  const algo =
    options.algo === undefined
      ? coinType === 60
        ? 'ethsecp256k1'
        : 'secp256k1'
      : options.algo
  assertAlgorithm(algo)
  return { algo, coinType }
}

/** Derives key material and addresses for a Cosmos chain from an Anvil identity preset. */
export function derive(preset: Preset, options: DerivationOptions): DerivedAccount {
  assertPreset(preset)
  assertBech32Prefix(options.bech32Prefix)
  const { algo, coinType } = resolveChainCryptography(options)
  const path = `m/44'/${coinType}'/0'/0/${preset.index}`
  const node = masterKey().derive(path)
  if (!node.privateKey) {
    throw new InvalidProfileError(`Failed to derive private key for ${path}`)
  }
  const privateKey = new Uint8Array(node.privateKey)
  const pubKey = secp256k1.getPublicKey(privateKey, true)
  const pubKeyBase64 = base64.encode(pubKey)

  if (algo === 'ethsecp256k1') {
    const uncompressed = secp256k1.getPublicKey(privateKey, false)
    const rawAddress = keccak_256(uncompressed.slice(1)).slice(-20)
    const ethereumHexAddress = toChecksumHexAddress(rawAddress)
    const bech32Address = bech32.encode(options.bech32Prefix, bech32.toWords(rawAddress))
    return {
      address: rawAddress,
      algo,
      bech32Address,
      coinType,
      ethereumHexAddress,
      id: preset.id,
      index: preset.index,
      name: preset.name,
      path,
      privateKey,
      pubKey,
      pubKeyBase64,
      pubKeyType: 'os/PubKeyEthSecp256k1',
    }
  }

  const rawAddress = ripemd160(sha256(pubKey))
  const bech32Address = bech32.encode(options.bech32Prefix, bech32.toWords(rawAddress))
  return {
    address: rawAddress,
    algo,
    bech32Address,
    coinType,
    id: preset.id,
    index: preset.index,
    name: preset.name,
    path,
    privateKey,
    pubKey,
    pubKeyBase64,
    pubKeyType: 'tendermint/PubKeySecp256k1',
  }
}

/** Derives the Bech32 address for `preset` on a Cosmos chain. */
export function address(preset: Preset, options: DerivationOptions): string {
  return derive(preset, options).bech32Address
}

function toChecksumHexAddress(bytes: Uint8Array): string {
  const lower = hex.encode(bytes)
  const hash = hex.encode(keccak_256(textEncoder.encode(lower)))
  let checksum = '0x'
  for (let index = 0; index < lower.length; index++) {
    const char = lower.charAt(index)
    const nibble = Number.parseInt(hash.charAt(index), 16)
    checksum += nibble >= 8 ? char.toUpperCase() : char
  }
  return checksum
}
