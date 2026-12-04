import { Json, Profile } from '@oallet/core'

import { DuplicateChainError, InvalidProfileError } from '../errors/errors.js'
import * as Identity from '../identity/identity.js'

export type Chain = {
  readonly algo: Identity.Algorithm
  readonly bech32Prefix: string
  readonly chainId: string
  readonly coinType: number
  readonly name?: string
}

export type ChainInput = {
  readonly algo?: Identity.Algorithm | undefined
  readonly bech32Prefix: string
  readonly chainId: string
  readonly coinType?: number | undefined
  readonly name?: string | undefined
}

export type ProviderTarget = 'cosmostation' | 'keplr'

export type Data = {
  readonly accounts: readonly Identity.Preset[]
  readonly chains: readonly Chain[]
  readonly isNanoLedger: boolean
  readonly providerTarget: ProviderTarget
}

export type Definition<Id extends string = string> = Profile.Definition<
  Data,
  'cosmos:keplr',
  Id
>

/** Validates and normalizes a Cosmos chain descriptor into serializable profile data. */
export function normalizeChain(input: ChainInput): Chain {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidProfileError('Cosmos chain configuration must be an object')
  }
  if (
    typeof input.chainId !== 'string' ||
    input.chainId.trim().length === 0 ||
    input.chainId.trim() !== input.chainId
  ) {
    throw new InvalidProfileError('Cosmos chainId must be a non-empty trimmed string')
  }
  Identity.assertBech32Prefix(input.bech32Prefix)
  const { algo, coinType } = Identity.resolveChainCryptography({
    algo: input.algo,
    coinType: input.coinType,
  })
  let normalizedName: string | undefined
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new InvalidProfileError('Cosmos chain name must be a non-empty string')
    }
    normalizedName = input.name.trim()
  }
  return Json.freeze({
    algo,
    bech32Prefix: input.bech32Prefix,
    chainId: input.chainId,
    coinType,
    ...(normalizedName === undefined ? {} : { name: normalizedName }),
  })
}

/** Defines a serializable Keplr-compatible Cosmos wallet profile. */
export function keplr<const Id extends string = string>(
  options: keplr.Options<Id>,
): Definition<Id> {
  if (!Array.isArray(options.accounts) || options.accounts.length === 0) {
    throw new InvalidProfileError('At least one account is required')
  }
  for (const account of options.accounts) Identity.assertPreset(account)
  if (
    new Set(options.accounts.map((account) => account.id)).size !==
    options.accounts.length
  ) {
    throw new InvalidProfileError('Accounts must be unique')
  }
  if (!Array.isArray(options.chains)) {
    throw new InvalidProfileError('Chains must be an array')
  }
  const chains: Chain[] = []
  const seenChains = new Set<string>()
  for (const chainInput of options.chains) {
    const chain = normalizeChain(chainInput)
    if (seenChains.has(chain.chainId)) {
      throw new DuplicateChainError(`Chain ${chain.chainId} is already configured`)
    }
    seenChains.add(chain.chainId)
    chains.push(chain)
  }
  const isNanoLedger = options.isNanoLedger ?? false
  if (typeof isNanoLedger !== 'boolean') {
    throw new InvalidProfileError('isNanoLedger must be a boolean')
  }
  const providerTarget = options.providerTarget ?? 'keplr'
  if (providerTarget !== 'keplr' && providerTarget !== 'cosmostation') {
    throw new InvalidProfileError(
      `Unsupported Cosmos providerTarget: ${String(providerTarget)}`,
    )
  }
  return Profile.define({
    data: {
      accounts: options.accounts,
      chains,
      isNanoLedger,
      providerTarget,
    },
    ...(options.icon === undefined ? {} : { icon: options.icon }),
    id: options.id,
    kind: 'cosmos:keplr',
    name: options.name,
    ...(options.rdns === undefined ? {} : { rdns: options.rdns }),
  })
}

export declare namespace keplr {
  type Options<Id extends string = string> = {
    readonly accounts: readonly Identity.Preset[]
    readonly chains: readonly ChainInput[]
    readonly icon?: string | undefined
    readonly id: Id
    readonly isNanoLedger?: boolean | undefined
    readonly name: string
    readonly providerTarget?: ProviderTarget | undefined
    readonly rdns?: string | undefined
  }
  type ReturnType<Id extends string = string> = Definition<Id>
}
