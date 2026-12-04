import type { Json } from '@oallet/core'

import { InvalidRequestError } from '../../errors/errors.js'
import type { BrowserRuntime } from '../runtime.js'
import type { SurfaceDescriptor } from './surface.js'

export type CosmosProfile = {
  readonly id: string
  readonly name: string
  readonly providerTarget: 'cosmostation' | 'keplr'
}

function cosmosProviderTarget(data: Json.Value): 'cosmostation' | 'keplr' {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const candidate = (data as Record<string, Json.Value>).providerTarget
    if (candidate === 'cosmostation') return 'cosmostation'
  }
  return 'keplr'
}

/** Browser injection surface for `cosmos:keplr` profiles via Keplr and Cosmostation shims. */
export const cosmosSurface: SurfaceDescriptor<CosmosProfile> = {
  kind: 'cosmos:keplr',
  extract(environment) {
    const seenTargets = new Set<'cosmostation' | 'keplr'>()
    return environment.profiles
      .filter((profile) => profile.kind === 'cosmos:keplr')
      .map(({ data, id, name }) => {
        const providerTarget = cosmosProviderTarget(data)
        if (seenTargets.has(providerTarget)) {
          throw new InvalidRequestError(
            `Multiple Cosmos wallets target the same browser surface: ${providerTarget}`,
          )
        }
        seenTargets.add(providerTarget)
        return {
          id,
          name,
          providerTarget,
        }
      })
  },
  install: function install(serializedProfiles: string) {
    const runtime = (
      globalThis as typeof globalThis & { __oallet_runtime_v1__?: BrowserRuntime }
    ).__oallet_runtime_v1__
    if (!runtime) return
    const profiles = JSON.parse(serializedProfiles) as readonly CosmosProfile[]

    const bytesToBase64 = (bytes: Uint8Array): string => {
      let binary = ''
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
      }
      return btoa(binary)
    }
    const base64ToBytes = (encoded: string): Uint8Array => {
      const binary = atob(encoded)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.charCodeAt(index)
      }
      return bytes
    }
    const serializeBytesField = (value: unknown): unknown => {
      if (typeof value === 'string') return value
      if (value instanceof Uint8Array) return bytesToBase64(value)
      if (ArrayBuffer.isView(value)) {
        return bytesToBase64(
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        )
      }
      return value
    }
    const serializeAccountNumber = (value: unknown): unknown => {
      if (typeof value === 'bigint' || typeof value === 'number') {
        return value.toString()
      }
      if (typeof value === 'string') return value
      if (value && typeof value === 'object') {
        const toStringFn = Reflect.get(value, 'toString')
        if (
          typeof toStringFn === 'function' &&
          toStringFn !== Object.prototype.toString
        ) {
          return String(Reflect.apply(toStringFn, value, []))
        }
      }
      return value
    }
    const stripUndefinedJson = (value: unknown): unknown => {
      if (value === null || typeof value !== 'object') return value
      if (Array.isArray(value)) return value.map((item) => stripUndefinedJson(item))
      const cleaned: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (entry !== undefined) cleaned[key] = stripUndefinedJson(entry)
      }
      return cleaned
    }
    const normalizeSignOptions = (
      defaults: Record<string, unknown> | undefined,
      explicit: unknown,
    ): Json.Value | undefined => {
      const normalized: Record<string, unknown> = {}
      let hasValue = false
      for (const source of [defaults, explicit]) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue
        for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
          if (value !== undefined) {
            normalized[key] = value
            hasValue = true
          }
        }
      }
      return hasValue ? (normalized as Json.Value) : undefined
    }

    for (const profile of profiles) {
      const target = profile.providerTarget === 'cosmostation' ? 'cosmostation' : 'keplr'
      const keystoreChangeEvent =
        target === 'cosmostation' ? 'cosmostation_keystorechange' : 'keplr_keystorechange'
      const registration = runtime.register({
        onEvent(event) {
          if (event === 'accountsChanged') {
            globalThis.window.dispatchEvent(new Event(keystoreChangeEvent))
          }
        },
        walletId: profile.id,
      })

      const keplrProvider = {
        defaultOptions: {
          sign: {} as Record<string, boolean | undefined>,
        },
        async disable(chainIds?: string | readonly string[]) {
          if (chainIds === undefined) {
            await registration.call('keplr_disable')
            return
          }
          const normalized =
            typeof chainIds === 'string'
              ? [chainIds]
              : Array.isArray(chainIds)
                ? [...chainIds]
                : chainIds
          await registration.call('keplr_disable', [normalized as Json.Value])
        },
        async enable(chainIds: string | readonly string[]) {
          const normalized =
            typeof chainIds === 'string'
              ? [chainIds]
              : Array.isArray(chainIds)
                ? [...chainIds]
                : chainIds
          await registration.call('keplr_enable', [normalized as Json.Value])
        },
        async experimentalSuggestChain(chainInfo: unknown) {
          await registration.call('keplr_experimentalSuggestChain', [
            stripUndefinedJson(chainInfo) as Json.Value,
          ])
        },
        async getKey(chainId: string) {
          const raw = (await registration.call('keplr_getKey', [chainId])) as {
            readonly address: string
            readonly algo: string
            readonly bech32Address: string
            readonly ethereumHexAddress?: string
            readonly isKeystone: boolean
            readonly isNanoLedger: boolean
            readonly name: string
            readonly pubKey: string
          }
          return {
            address: base64ToBytes(raw.address),
            algo: raw.algo,
            bech32Address: raw.bech32Address,
            ...(raw.ethereumHexAddress === undefined
              ? {}
              : { ethereumHexAddress: raw.ethereumHexAddress }),
            isKeystone: raw.isKeystone,
            isNanoLedger: raw.isNanoLedger,
            name: raw.name,
            pubKey: base64ToBytes(raw.pubKey),
          }
        },
        getOfflineSigner(chainId: string, signOptions?: Record<string, boolean>) {
          return {
            async getAccounts() {
              const accounts = (await registration.call('keplr_getAccounts', [
                chainId,
              ])) as readonly {
                readonly address: string
                readonly algo: string
                readonly pubkey: string
              }[]
              return accounts.map((account) => ({
                address: account.address,
                algo: account.algo,
                pubkey: base64ToBytes(account.pubkey),
              }))
            },
            signAmino(signer: string, signDoc: unknown) {
              return keplrProvider.signAmino(chainId, signer, signDoc, signOptions)
            },
            signDirect(signer: string, signDoc: unknown) {
              return keplrProvider.signDirect(chainId, signer, signDoc, signOptions)
            },
          }
        },
        async getOfflineSignerAuto(
          chainId: string,
          signOptions?: Record<string, boolean>,
        ) {
          const key = await keplrProvider.getKey(chainId)
          return key.isNanoLedger
            ? keplrProvider.getOfflineSignerOnlyAmino(chainId, signOptions)
            : keplrProvider.getOfflineSigner(chainId, signOptions)
        },
        getOfflineSignerOnlyAmino(
          chainId: string,
          signOptions?: Record<string, boolean>,
        ) {
          return {
            async getAccounts() {
              const accounts = (await registration.call('keplr_getAccounts', [
                chainId,
              ])) as readonly {
                readonly address: string
                readonly algo: string
                readonly pubkey: string
              }[]
              return accounts.map((account) => ({
                address: account.address,
                algo: account.algo,
                pubkey: base64ToBytes(account.pubkey),
              }))
            },
            signAmino(signer: string, signDoc: unknown) {
              return keplrProvider.signAmino(chainId, signer, signDoc, signOptions)
            },
          }
        },
        async signAmino(
          chainId: string,
          signer: string,
          signDoc: unknown,
          signOptions?: unknown,
        ) {
          const effectiveOptions = normalizeSignOptions(
            keplrProvider.defaultOptions?.sign,
            signOptions,
          )
          const cleanDoc = stripUndefinedJson(signDoc) as Json.Value
          return registration.call(
            'keplr_signAmino',
            effectiveOptions === undefined
              ? [chainId, signer, cleanDoc]
              : [chainId, signer, cleanDoc, effectiveOptions],
          )
        },
        async signDirect(
          chainId: string,
          signer: string,
          signDoc: unknown,
          signOptions?: unknown,
        ) {
          const candidate =
            signDoc && typeof signDoc === 'object' && !Array.isArray(signDoc)
              ? (signDoc as {
                  readonly accountNumber?: unknown
                  readonly authInfoBytes?: unknown
                  readonly bodyBytes?: unknown
                  readonly chainId?: unknown
                })
              : undefined
          const wireDoc = candidate
            ? {
                accountNumber: serializeAccountNumber(candidate.accountNumber),
                authInfoBytes: serializeBytesField(candidate.authInfoBytes),
                bodyBytes: serializeBytesField(candidate.bodyBytes),
                chainId: candidate.chainId,
              }
            : signDoc
          const effectiveOptions = normalizeSignOptions(
            keplrProvider.defaultOptions?.sign,
            signOptions,
          )
          const response = (await registration.call(
            'keplr_signDirect',
            effectiveOptions === undefined
              ? [chainId, signer, wireDoc as Json.Value]
              : [chainId, signer, wireDoc as Json.Value, effectiveOptions],
          )) as {
            readonly signature: Json.Value
            readonly signed: {
              readonly accountNumber: string
              readonly authInfoBytes: string
              readonly bodyBytes: string
              readonly chainId: string
            }
          }
          return {
            signature: response.signature,
            signed: {
              accountNumber: BigInt(response.signed.accountNumber),
              authInfoBytes: base64ToBytes(response.signed.authInfoBytes),
              bodyBytes: base64ToBytes(response.signed.bodyBytes),
              chainId: response.signed.chainId,
            },
          }
        },
      }
      if (target === 'cosmostation') {
        const win = globalThis.window as unknown as Record<string, unknown>
        const existing =
          win.cosmostation && typeof win.cosmostation === 'object'
            ? (win.cosmostation as Record<string, unknown>)
            : {}
        const existingProviders =
          existing.providers && typeof existing.providers === 'object'
            ? (existing.providers as Record<string, unknown>)
            : {}
        win.cosmostation = {
          ...existing,
          providers: {
            ...existingProviders,
            keplr: keplrProvider,
          },
        }
      } else {
        Object.assign(globalThis.window, {
          getOfflineSigner: (chainId: string, signOptions?: Record<string, boolean>) =>
            keplrProvider.getOfflineSigner(chainId, signOptions),
          getOfflineSignerAuto: (
            chainId: string,
            signOptions?: Record<string, boolean>,
          ) => keplrProvider.getOfflineSignerAuto(chainId, signOptions),
          getOfflineSignerOnlyAmino: (
            chainId: string,
            signOptions?: Record<string, boolean>,
          ) => keplrProvider.getOfflineSignerOnlyAmino(chainId, signOptions),
          keplr: keplrProvider,
        })
      }
    }
  },
}
