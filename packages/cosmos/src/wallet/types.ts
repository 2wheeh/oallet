import type { Request as CoreRequest, Wallet as CoreWallet } from '@oallet/core'

import type * as Connection from '../connection/connection.js'
import type * as Identity from '../identity/identity.js'
import type * as Profile from '../profile/keplr.js'
import type * as Signing from '../signing/exports.js'

export type ChainControls = {
  add(chain: Profile.ChainInput): void
  list(): readonly Profile.Chain[]
  remove(chainId: string): Promise<void>
}

export type Controls = {
  readonly chains: ChainControls
  readonly connections: Connection.Collection
}

export type KeyResult = {
  readonly address: string
  readonly algo: Identity.Algorithm
  readonly bech32Address: string
  readonly ethereumHexAddress?: string
  readonly isKeystone: false
  readonly isNanoLedger: boolean
  readonly name: string
  readonly pubKey: string
}

export type AccountResult = {
  readonly address: string
  readonly algo: Identity.Algorithm
  readonly pubkey: string
}

export type SuggestedChainInfo =
  | Profile.ChainInput
  | {
      readonly algo?: Identity.Algorithm | undefined
      readonly bech32Config?:
        | {
            readonly bech32PrefixAccAddr?: string | undefined
          }
        | undefined
      readonly bech32Prefix?: string | undefined
      readonly bip44?: { readonly coinType?: number | undefined } | undefined
      readonly chainId: string
      readonly chainName?: string | undefined
      readonly coinType?: number | undefined
      readonly features?: readonly string[] | undefined
      readonly name?: string | undefined
    }

export type RequestDefinitions = {
  readonly keplr_enable: CoreRequest.Definition<
    readonly [chainIds: readonly string[]],
    {
      readonly accounts: readonly string[]
      readonly chainIds: readonly string[]
      readonly type: 'enable'
    },
    Connection.Instance
  >
  readonly keplr_experimentalSuggestChain: CoreRequest.Definition<
    readonly [chainInfo: SuggestedChainInfo],
    {
      readonly chain: Profile.Chain
      readonly type: 'suggestChain'
    },
    null
  >
  readonly keplr_signAmino: CoreRequest.Definition<
    readonly [
      chainId: string,
      signer: string,
      signDoc: Signing.StdSignDoc,
      signOptions?: Signing.SignOptions,
    ],
    {
      readonly algo: Identity.Algorithm
      readonly chainId: string
      readonly isNanoLedger: boolean
      readonly signDoc: Signing.StdSignDoc
      readonly signer: string
      readonly signOptions?: Signing.SignOptions
      readonly type: 'signAmino'
    },
    Signing.AminoSignResponse
  >
  readonly keplr_signDirect: CoreRequest.Definition<
    readonly [
      chainId: string,
      signer: string,
      signDoc: Signing.DirectSignDoc,
      signOptions?: Signing.SignOptions,
    ],
    {
      readonly algo: Identity.Algorithm
      readonly chainId: string
      readonly isNanoLedger: false
      readonly signDoc: Signing.DirectSignDoc
      readonly signer: string
      readonly signOptions?: Signing.SignOptions
      readonly type: 'signDirect'
    },
    Signing.DirectSignResponse
  >
}

export type Instance<Id extends string = string> = CoreWallet.Adapter<
  Controls,
  RequestDefinitions,
  Profile.Definition<Id>
> & {
  readonly profile: Profile.Definition<Id>
}
