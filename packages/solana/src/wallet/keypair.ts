import type * as Identity from '../identity/identity.js'
import * as Profile from '../profile/keypair.js'
import { create, type Instance } from './create.js'
import type { ChainBinding } from './send-transaction.js'

/** Creates a Solana Wallet Standard adapter directly from keypair profile options. */
export function keypair<const Id extends string = string>(
  options: keypair.Options<Id>,
): Instance<Id> {
  const profileChains = options.chains.map((entry) =>
    typeof entry === 'string' ? entry : entry.chain,
  )
  const bindings = options.chains.filter(
    (entry): entry is ChainBinding => typeof entry !== 'string',
  )
  const profile = Profile.keypair({
    accounts: options.accounts,
    chains: profileChains,
    ...(options.icon === undefined ? {} : { icon: options.icon }),
    id: options.id,
    name: options.name,
    ...(options.rdns === undefined ? {} : { rdns: options.rdns }),
  })
  return create({
    profile,
    ...(bindings.length === 0 ? {} : { chains: bindings }),
    ...(options.transactionTimeoutMs === undefined
      ? {}
      : { transactionTimeoutMs: options.transactionTimeoutMs }),
  })
}

export declare namespace keypair {
  type Options<Id extends string = string> = {
    readonly accounts: readonly Identity.Preset[]
    readonly chains: readonly (ChainBinding | Profile.Chain)[]
    readonly icon?: string | undefined
    readonly id: Id
    readonly name: string
    readonly rdns?: string | undefined
    readonly transactionTimeoutMs?: number | undefined
  }
  type ReturnType<Id extends string = string> = Instance<Id>
}
