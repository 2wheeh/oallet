import { Json } from '@oallet/core'

import {
  DuplicateChainError,
  InvalidParamsError,
  InvalidProfileError,
} from '../errors/errors.js'
import * as Identity from '../identity/identity.js'
import * as Profile from '../profile/keplr.js'
import { encodeDirectSignDoc } from '../signing/direct.js'
import type { Coin, StdFee, StdSignDoc } from '../signing/amino.js'
import type { SignOptions } from '../signing/shared.js'
import type { DirectSignDoc } from '../signing/direct.js'

const uintStringPattern = /^(0|[1-9][0-9]*)$/
const ethFeatureHints = new Set(['eth-address-gen', 'eth-key-sign', 'ethsecp256k1'])

export type SnapshotConnection = {
  readonly accounts: readonly Identity.Preset[]
  readonly connected: boolean
  readonly enabledChains: readonly string[]
  readonly id: string
  readonly isNanoLedger: boolean
  readonly origin: string
}

export type ParsedSnapshot = {
  readonly chains: readonly Profile.Chain[]
  readonly connections: readonly SnapshotConnection[]
}

/** Ensures RPC params contain a tuple of at least `minimumLength` items. */
export function tuple(
  params: Json.Value | undefined,
  minimumLength: number,
  method: string,
  maximumLength: number = minimumLength,
): readonly Json.Value[] {
  if (
    !Array.isArray(params) ||
    params.length < minimumLength ||
    params.length > maximumLength
  ) {
    invalidParams(method)
  }
  return params
}

/** Parses `[chainIds]` for `keplr_enable` and deduplicates preserving order. */
export function parseEnableParams(params: Json.Value | undefined): readonly string[] {
  const [chainIds] = tuple(params, 1, 'keplr_enable')
  return parseNonEmptyChainIdArray(chainIds, 'keplr_enable')
}

/** Parses optional `[chainIds]` for `keplr_disable`; returns `undefined` to disable all. */
export function parseDisableParams(
  params: Json.Value | undefined,
): readonly string[] | undefined {
  if (params === undefined) return undefined
  if (!Array.isArray(params)) invalidParams('keplr_disable')
  if (params.length === 0 || (params.length === 1 && params[0] === undefined)) {
    return undefined
  }
  if (params.length > 1) invalidParams('keplr_disable')
  const candidate = params[0]
  if (!Array.isArray(candidate)) invalidParams('keplr_disable')
  if (candidate.length === 0) return undefined
  return parseNonEmptyChainIdArray(candidate, 'keplr_disable')
}

/** Parses single `[chainId]` argument for `keplr_getKey` and `keplr_getAccounts`. */
export function parseChainIdParam(
  params: Json.Value | undefined,
  method: string,
): string {
  const [chainId] = tuple(params, 1, method)
  return parseNonEmptyString(chainId, method)
}

/** Normalizes both Keplr `ChainInfo` payloads and concise `Profile.ChainInput`. */
export function parseSuggestedChain(params: Json.Value | undefined): Profile.Chain {
  const [raw] = tuple(params, 1, 'keplr_experimentalSuggestChain')
  const record = expectObject(raw, 'keplr_experimentalSuggestChain')
  const chainId = record.chainId
  if (typeof chainId !== 'string') invalidParams('keplr_experimentalSuggestChain')

  const bech32Config =
    record.bech32Config === undefined
      ? undefined
      : expectObject(record.bech32Config, 'keplr_experimentalSuggestChain')
  const bech32Prefix =
    record.bech32Prefix !== undefined
      ? record.bech32Prefix
      : bech32Config?.bech32PrefixAccAddr
  if (typeof bech32Prefix !== 'string') invalidParams('keplr_experimentalSuggestChain')

  const bip44 =
    record.bip44 === undefined
      ? undefined
      : expectObject(record.bip44, 'keplr_experimentalSuggestChain')
  const coinType = record.coinType !== undefined ? record.coinType : bip44?.coinType
  if (coinType !== undefined && typeof coinType !== 'number') {
    invalidParams('keplr_experimentalSuggestChain')
  }

  let algo: Identity.Algorithm | undefined
  if (record.algo !== undefined) {
    if (record.algo !== 'secp256k1' && record.algo !== 'ethsecp256k1') {
      invalidParams('keplr_experimentalSuggestChain')
    }
    algo = record.algo
  } else if (record.features !== undefined) {
    if (
      !Array.isArray(record.features) ||
      !record.features.every((feature) => typeof feature === 'string')
    ) {
      invalidParams('keplr_experimentalSuggestChain')
    }
    if (record.features.some((feature) => ethFeatureHints.has(feature))) {
      algo = 'ethsecp256k1'
    }
  }

  const name = record.name !== undefined ? record.name : record.chainName
  if (name !== undefined && typeof name !== 'string') {
    invalidParams('keplr_experimentalSuggestChain')
  }

  try {
    return Profile.normalizeChain({
      algo,
      bech32Prefix,
      chainId,
      coinType,
      name,
    })
  } catch (error) {
    if (error instanceof InvalidProfileError) {
      throw new InvalidParamsError(error.message, { cause: error })
    }
    throw error
  }
}

/** Parses and validates `[chainId, signer, signDoc, signOptions?]` for `keplr_signDirect`. */
export function parseSignDirectParams(params: Json.Value | undefined): {
  readonly chainId: string
  readonly signDoc: DirectSignDoc
  readonly signOptions?: SignOptions | undefined
  readonly signer: string
} {
  const args = tuple(params, 3, 'keplr_signDirect', 4)
  const chainId = parseNonEmptyString(args[0], 'keplr_signDirect')
  const signer = parseNonEmptyString(args[1], 'keplr_signDirect')
  const rawDoc = expectObject(args[2], 'keplr_signDirect')
  if (
    typeof rawDoc.bodyBytes !== 'string' ||
    typeof rawDoc.authInfoBytes !== 'string' ||
    typeof rawDoc.chainId !== 'string' ||
    rawDoc.chainId !== chainId
  ) {
    invalidParams('keplr_signDirect')
  }
  const accountNumber = normalizeUintString(rawDoc.accountNumber, 'keplr_signDirect')
  const signDoc: DirectSignDoc = {
    accountNumber,
    authInfoBytes: rawDoc.authInfoBytes,
    bodyBytes: rawDoc.bodyBytes,
    chainId: rawDoc.chainId,
  }
  try {
    encodeDirectSignDoc(signDoc)
  } catch (cause) {
    throw new InvalidParamsError('Method keplr_signDirect received invalid signDoc', {
      cause,
    })
  }
  const signOptions =
    args.length >= 4 && args[3] !== undefined
      ? parseSignOptions(args[3], 'keplr_signDirect')
      : undefined
  return {
    chainId,
    signDoc,
    ...(signOptions === undefined ? {} : { signOptions }),
    signer,
  }
}

/** Parses and validates `[chainId, signer, signDoc, signOptions?]` for `keplr_signAmino`. */
export function parseSignAminoParams(params: Json.Value | undefined): {
  readonly chainId: string
  readonly signDoc: StdSignDoc
  readonly signOptions?: SignOptions | undefined
  readonly signer: string
} {
  const args = tuple(params, 3, 'keplr_signAmino', 4)
  const chainId = parseNonEmptyString(args[0], 'keplr_signAmino')
  const signer = parseNonEmptyString(args[1], 'keplr_signAmino')
  const rawDoc = expectObject(args[2], 'keplr_signAmino')

  if (
    typeof rawDoc.chain_id !== 'string' ||
    rawDoc.chain_id !== chainId ||
    typeof rawDoc.memo !== 'string'
  ) {
    invalidParams('keplr_signAmino')
  }
  const accountNumber = normalizeUintString(rawDoc.account_number, 'keplr_signAmino')
  const sequence = normalizeUintString(rawDoc.sequence, 'keplr_signAmino')
  const fee = parseStdFee(rawDoc.fee)
  if (!Array.isArray(rawDoc.msgs)) invalidParams('keplr_signAmino')
  const msgs = rawDoc.msgs.map((item) => {
    const msg = expectObject(item, 'keplr_signAmino')
    const type = parseNonEmptyString(msg.type, 'keplr_signAmino')
    if (msg.value === undefined || !Json.isValue(msg.value)) {
      invalidParams('keplr_signAmino')
    }
    return { type, value: msg.value }
  })
  const timeoutHeight =
    rawDoc.timeout_height === undefined
      ? undefined
      : normalizeUintString(rawDoc.timeout_height, 'keplr_signAmino')

  const signDoc: StdSignDoc = {
    account_number: accountNumber,
    chain_id: rawDoc.chain_id,
    fee,
    memo: rawDoc.memo,
    msgs,
    sequence,
    ...(timeoutHeight === undefined ? {} : { timeout_height: timeoutHeight }),
  }
  const signOptions =
    args.length >= 4 && args[3] !== undefined
      ? parseSignOptions(args[3], 'keplr_signAmino')
      : undefined
  return {
    chainId,
    signDoc,
    ...(signOptions === undefined ? {} : { signOptions }),
    signer,
  }
}

/** Parses and validates a Cosmos wallet snapshot against `profile`. */
export function parseSnapshot(
  snapshot: Json.Value,
  profile: Profile.Definition,
): ParsedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new InvalidProfileError('Cosmos wallet snapshot must be an object')
  }
  const record = snapshot as Record<string, Json.Value>
  if (
    record.schemaVersion !== 1 ||
    !Array.isArray(record.chains) ||
    !Array.isArray(record.connections)
  ) {
    throw new InvalidProfileError('Cosmos wallet snapshot version is not supported')
  }

  const chains: Profile.Chain[] = []
  const chainIds = new Set<string>()
  for (const candidate of record.chains) {
    const chain = Profile.normalizeChain(candidate as Profile.ChainInput)
    if (chainIds.has(chain.chainId)) {
      throw new DuplicateChainError(`Duplicate chain ${chain.chainId} in snapshot`)
    }
    chainIds.add(chain.chainId)
    chains.push(chain)
  }

  const origins = new Set<string>()
  const ids = new Set<string>()
  const connections = record.connections.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new InvalidProfileError('Cosmos snapshot contains an invalid connection')
    }
    const entry = value as Record<string, Json.Value>
    if (
      typeof entry.id !== 'string' ||
      entry.id.trim().length === 0 ||
      typeof entry.origin !== 'string' ||
      entry.origin.trim().length === 0 ||
      typeof entry.connected !== 'boolean' ||
      typeof entry.isNanoLedger !== 'boolean' ||
      !Array.isArray(entry.accounts) ||
      !entry.accounts.every((account) => typeof account === 'string') ||
      !Array.isArray(entry.enabledChains) ||
      !entry.enabledChains.every((chainId) => typeof chainId === 'string')
    ) {
      throw new InvalidProfileError('Cosmos snapshot contains invalid connection fields')
    }
    if (origins.has(entry.origin) || ids.has(entry.id)) {
      throw new InvalidProfileError(
        'Cosmos snapshot connection identifiers must be unique',
      )
    }
    origins.add(entry.origin)
    ids.add(entry.id)

    const accountIds = entry.accounts as string[]
    if (accountIds.length === 0) {
      throw new InvalidProfileError(
        'Snapshot connection must include at least one account',
      )
    }
    const accounts = accountIds.map((accountId) => {
      const account = profile.data.accounts.find(
        (candidate) => candidate.id === accountId,
      )
      if (!account) {
        throw new InvalidProfileError(
          `Snapshot account ${accountId} is not part of ${profile.id}`,
        )
      }
      return account
    })
    if (new Set(accounts).size !== accounts.length) {
      throw new InvalidProfileError('Snapshot accounts must be unique')
    }

    const enabledChains = entry.enabledChains as string[]
    if (new Set(enabledChains).size !== enabledChains.length) {
      throw new InvalidProfileError('Snapshot enabledChains must be unique')
    }
    for (const chainId of enabledChains) {
      if (!chainIds.has(chainId)) {
        throw new InvalidProfileError(
          `Snapshot enabled chain ${chainId} is not registered in snapshot chains`,
        )
      }
    }

    return {
      accounts,
      connected: entry.connected,
      enabledChains,
      id: entry.id,
      isNanoLedger: entry.isNanoLedger,
      origin: entry.origin,
    }
  })

  return { chains, connections }
}

function parseNonEmptyChainIdArray(
  value: Json.Value | undefined,
  method: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) invalidParams(method)
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const chainId = parseNonEmptyString(item, method)
    if (!seen.has(chainId)) {
      seen.add(chainId)
      unique.push(chainId)
    }
  }
  return unique
}

function parseNonEmptyString(value: unknown, method: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    invalidParams(method)
  }
  return value
}

function expectObject(value: unknown, method: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalidParams(method)
  }
  return value as Record<string, unknown>
}

function normalizeUintString(value: unknown, method: string): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) invalidParams(method)
    return String(value)
  }
  if (typeof value === 'string' && uintStringPattern.test(value)) {
    return value
  }
  invalidParams(method)
}

function parseStdFee(value: unknown): StdFee {
  const fee = expectObject(value, 'keplr_signAmino')
  const gas = normalizeUintString(fee.gas, 'keplr_signAmino')
  if (!Array.isArray(fee.amount)) invalidParams('keplr_signAmino')
  const amount: Coin[] = fee.amount.map((item) => {
    const coin = expectObject(item, 'keplr_signAmino')
    return {
      amount: normalizeUintString(coin.amount, 'keplr_signAmino'),
      denom: parseNonEmptyString(coin.denom, 'keplr_signAmino'),
    }
  })
  let payer: string | undefined
  if (fee.payer !== undefined) {
    payer = parseNonEmptyString(fee.payer, 'keplr_signAmino')
  }
  let granter: string | undefined
  if (fee.granter !== undefined) {
    granter = parseNonEmptyString(fee.granter, 'keplr_signAmino')
  }
  return {
    amount,
    gas,
    ...(granter === undefined ? {} : { granter }),
    ...(payer === undefined ? {} : { payer }),
  }
}

function parseSignOptions(value: unknown, method: string): SignOptions {
  const options = expectObject(value, method)
  const normalized: {
    disableBalanceCheck?: boolean
    preferNoSetFee?: boolean
    preferNoSetMemo?: boolean
  } = {}
  if (options.disableBalanceCheck !== undefined) {
    if (typeof options.disableBalanceCheck !== 'boolean') invalidParams(method)
    normalized.disableBalanceCheck = options.disableBalanceCheck
  }
  if (options.preferNoSetFee !== undefined) {
    if (typeof options.preferNoSetFee !== 'boolean') invalidParams(method)
    normalized.preferNoSetFee = options.preferNoSetFee
  }
  if (options.preferNoSetMemo !== undefined) {
    if (typeof options.preferNoSetMemo !== 'boolean') invalidParams(method)
    normalized.preferNoSetMemo = options.preferNoSetMemo
  }
  return normalized
}

export function invalidParams(method: string): never {
  throw new InvalidParamsError(`Method ${method} received invalid parameters`)
}
