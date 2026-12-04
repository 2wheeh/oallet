import type { Wallet as CoreWallet } from '@oallet/core'
import { base64 } from '@scure/base'

import type * as Connection from '../connection/connection.js'
import {
  ChainNotRegisteredError,
  ConnectionDisposedError,
  ConnectionNotFoundError,
  DuplicateChainError,
  InvalidParamsError,
  LedgerDirectUnsupportedError,
  SignerMismatchError,
  StaleConnectionError,
  UnauthorizedError,
  UnsupportedMethodError,
  WalletDisconnectedError,
} from '../errors/errors.js'
import * as Identity from '../identity/identity.js'
import * as Profile from '../profile/keplr.js'
import { signAmino } from '../signing/amino.js'
import { signDirect } from '../signing/direct.js'
import {
  invalidParams,
  parseChainIdParam,
  parseDisableParams,
  parseEnableParams,
  parseSignAminoParams,
  parseSignDirectParams,
  parseSnapshot,
  parseSuggestedChain,
} from './parse.js'
import type { AccountResult, Controls, Instance, KeyResult } from './types.js'

export type {
  AccountResult,
  ChainControls,
  Controls,
  Instance,
  KeyResult,
  RequestDefinitions,
  SuggestedChainInfo,
} from './types.js'

type ConnectionState = {
  accounts: readonly Identity.Preset[]
  connected: boolean
  enabledChains: string[]
  handle: Connection.Instance
  isNanoLedger: boolean
  status: 'active' | 'disposed' | 'stale'
}

type ConnectionView = {
  readonly accounts: readonly string[]
  readonly chainIds: readonly string[]
  readonly connected: boolean
  readonly connectionId?: string | undefined
  readonly isNanoLedger: boolean
}

/** Creates an in-process Cosmos wallet adapter instance from a `cosmos:keplr` profile. */
export function create<const Id extends string = string>(
  options: create.Options<Id>,
): Instance<Id> {
  const { profile } = options
  const registeredChains = new Map<string, Profile.Chain>()
  for (const chain of profile.data.chains) registeredChains.set(chain.chainId, chain)
  const connections = new Map<string, ConnectionState>()
  let emit: CoreWallet.AdapterContext['emit'] = async () => undefined
  let disposed = false

  const assertNotDisposed = () => {
    if (disposed) {
      throw new ConnectionDisposedError(`Wallet ${profile.id} is disposed`)
    }
  }

  const controls: Controls = Object.freeze({
    chains: Object.freeze({
      add(chainInput: Profile.ChainInput) {
        assertNotDisposed()
        const chain = Profile.normalizeChain(chainInput)
        if (registeredChains.has(chain.chainId)) {
          throw new DuplicateChainError(`Chain ${chain.chainId} is already registered`)
        }
        registeredChains.set(chain.chainId, chain)
      },
      list() {
        assertNotDisposed()
        return Object.freeze([...registeredChains.values()])
      },
      async remove(chainId: string) {
        assertNotDisposed()
        registeredChains.delete(chainId)
        for (const [origin, connection] of [...connections.entries()].sort(
          ([left], [right]) => left.localeCompare(right),
        )) {
          const before = view(connection)
          connection.enabledChains = connection.enabledChains.filter(
            (candidate) => candidate !== chainId,
          )
          if (connection.connected && connection.enabledChains.length === 0) {
            connection.connected = false
          }
          await emitDiff(emit, origin, before, view(connection))
        }
      },
    }),
    connections: Object.freeze({
      get(origin: string) {
        assertNotDisposed()
        const connection = connections.get(origin)
        if (!connection) {
          throw new ConnectionNotFoundError(
            `Wallet ${profile.id} has no connection for ${origin}`,
          )
        }
        return connection.handle
      },
    }),
  })

  const adapter: Instance<Id> = {
    bind(context) {
      emit = (event) => context.emit(event)
    },
    controls,
    dispose() {
      disposed = true
      for (const connection of connections.values()) connection.status = 'disposed'
      connections.clear()
    },
    profile,
    async prepare(input) {
      assertNotDisposed()
      if (input.method === 'keplr_enable') {
        const chainIds = parseEnableParams(input.params)
        for (const chainId of chainIds) getRegisteredChain(registeredChains, chainId)
        const connection = getOrCreateConnection(connections, profile, emit, input.origin)
        if (
          connection.connected &&
          chainIds.every((chainId) => connection.enabledChains.includes(chainId))
        ) {
          return { type: 'return', value: null }
        }
        return {
          type: 'interactive',
          async approve() {
            assertNotDisposed()
            for (const chainId of chainIds) getRegisteredChain(registeredChains, chainId)
            const wasConnected = connection.connected
            connection.connected = true
            connection.enabledChains = mergeUnique(connection.enabledChains, chainIds)
            if (!wasConnected) {
              await emit({
                connectionId: connection.handle.id,
                data: { chainIds: [...connection.enabledChains] },
                name: 'connect',
                origin: input.origin,
              })
            }
            return null
          },
          controllerResult: () => connection.handle,
          data: {
            accounts: connection.accounts.map((account) => account.id),
            chainIds: [...chainIds],
            type: 'enable',
          },
        }
      }

      if (input.method === 'keplr_disable') {
        const chainIds = parseDisableParams(input.params)
        const connection = connections.get(input.origin)
        if (!connection) return { type: 'return', value: null }
        const wasConnected = connection.connected
        if (chainIds === undefined) {
          connection.enabledChains = []
          connection.connected = false
        } else {
          const disabled = new Set(chainIds)
          connection.enabledChains = connection.enabledChains.filter(
            (candidate) => !disabled.has(candidate),
          )
          if (connection.enabledChains.length === 0) connection.connected = false
        }
        if (wasConnected && !connection.connected) {
          await emit({
            connectionId: connection.handle.id,
            data: { code: 4900, message: 'The provider is disconnected' },
            name: 'disconnect',
            origin: input.origin,
          })
        }
        return { type: 'return', value: null }
      }

      if (input.method === 'keplr_experimentalSuggestChain') {
        const chain = parseSuggestedChain(input.params)
        if (registeredChains.has(chain.chainId)) {
          return { type: 'return', value: null }
        }
        return {
          type: 'interactive',
          approve() {
            assertNotDisposed()
            if (!registeredChains.has(chain.chainId)) {
              registeredChains.set(chain.chainId, chain)
            }
            return null
          },
          data: { chain, type: 'suggestChain' },
        }
      }

      if (input.method === 'keplr_getKey') {
        const chainId = parseChainIdParam(input.params, input.method)
        const { chain, connection } = authorizeChainAccess(
          registeredChains,
          connections.get(input.origin),
          chainId,
          input.origin,
        )
        const active = connection.accounts[0]
        if (!active) {
          throw new UnauthorizedError(`No active account for ${input.origin}`)
        }
        const derived = Identity.derive(active, chain)
        const key: KeyResult = {
          address: base64.encode(derived.address),
          algo: derived.algo,
          bech32Address: derived.bech32Address,
          ...(derived.ethereumHexAddress === undefined
            ? {}
            : { ethereumHexAddress: derived.ethereumHexAddress }),
          isKeystone: false,
          isNanoLedger: connection.isNanoLedger,
          name: derived.name,
          pubKey: derived.pubKeyBase64,
        }
        return { type: 'return', value: key }
      }

      if (input.method === 'keplr_getAccounts') {
        const chainId = parseChainIdParam(input.params, input.method)
        const { chain, connection } = authorizeChainAccess(
          registeredChains,
          connections.get(input.origin),
          chainId,
          input.origin,
        )
        const result: AccountResult[] = connection.accounts.map((preset) => {
          const derived = Identity.derive(preset, chain)
          return {
            address: derived.bech32Address,
            algo: derived.algo,
            pubkey: derived.pubKeyBase64,
          }
        })
        return { type: 'return', value: result }
      }

      if (input.method === 'keplr_signDirect') {
        const parsed = parseSignDirectParams(input.params)
        const { chain, connection } = authorizeChainAccess(
          registeredChains,
          connections.get(input.origin),
          parsed.chainId,
          input.origin,
        )
        if (connection.isNanoLedger) {
          throw new LedgerDirectUnsupportedError(
            'Ledger hardware devices do not support Direct protobuf signing',
          )
        }
        resolveSignerAccount(connection, chain, parsed.signer)
        return {
          type: 'interactive',
          approve() {
            assertNotDisposed()
            const { chain: activeChain, connection: activeConnection } =
              authorizeChainAccess(
                registeredChains,
                connection,
                parsed.chainId,
                input.origin,
              )
            if (activeConnection.isNanoLedger) {
              throw new LedgerDirectUnsupportedError(
                'Ledger hardware devices do not support Direct protobuf signing',
              )
            }
            const derived = resolveSignerAccount(
              activeConnection,
              activeChain,
              parsed.signer,
            )
            return signDirect(derived, parsed.signDoc)
          },
          data: {
            algo: chain.algo,
            chainId: parsed.chainId,
            isNanoLedger: false,
            signDoc: parsed.signDoc,
            ...(parsed.signOptions === undefined
              ? {}
              : { signOptions: parsed.signOptions }),
            signer: parsed.signer,
            type: 'signDirect',
          },
        }
      }

      if (input.method === 'keplr_signAmino') {
        const parsed = parseSignAminoParams(input.params)
        const { chain, connection } = authorizeChainAccess(
          registeredChains,
          connections.get(input.origin),
          parsed.chainId,
          input.origin,
        )
        resolveSignerAccount(connection, chain, parsed.signer)
        return {
          type: 'interactive',
          approve() {
            assertNotDisposed()
            const { chain: activeChain, connection: activeConnection } =
              authorizeChainAccess(
                registeredChains,
                connection,
                parsed.chainId,
                input.origin,
              )
            const derived = resolveSignerAccount(
              activeConnection,
              activeChain,
              parsed.signer,
            )
            return signAmino(derived, parsed.signDoc)
          },
          data: {
            algo: chain.algo,
            chainId: parsed.chainId,
            isNanoLedger: connection.isNanoLedger,
            signDoc: parsed.signDoc,
            ...(parsed.signOptions === undefined
              ? {}
              : { signOptions: parsed.signOptions }),
            signer: parsed.signer,
            type: 'signAmino',
          },
        }
      }

      throw new UnsupportedMethodError(`Method ${input.method} is not supported`)
    },
    async reset() {
      assertNotDisposed()
      const before = new Map(
        [...connections].map(([origin, connection]) => [origin, view(connection)]),
      )
      registeredChains.clear()
      for (const chain of profile.data.chains) registeredChains.set(chain.chainId, chain)
      for (const connection of connections.values()) {
        connection.accounts = defaultAccounts(profile)
        connection.connected = false
        connection.enabledChains = []
        connection.isNanoLedger = profile.data.isNanoLedger
      }
      for (const origin of [...connections.keys()].sort()) {
        await emitDiff(
          emit,
          origin,
          before.get(origin) as ConnectionView,
          view(connections.get(origin) as ConnectionState),
        )
      }
    },
    async restore(snapshot) {
      assertNotDisposed()
      const parsed = parseSnapshot(snapshot, profile)
      const before = new Map(
        [...connections].map(([origin, connection]) => [origin, view(connection)]),
      )
      registeredChains.clear()
      for (const chain of parsed.chains) registeredChains.set(chain.chainId, chain)

      const restoredOrigins = new Set(parsed.connections.map((entry) => entry.origin))
      for (const [origin, connection] of connections) {
        if (!restoredOrigins.has(origin)) {
          connection.status = 'stale'
          connections.delete(origin)
        }
      }
      for (const entry of parsed.connections) {
        const existing = connections.get(entry.origin)
        if (existing?.handle.id === entry.id) {
          existing.accounts = [...entry.accounts]
          existing.connected = entry.connected
          existing.enabledChains = [...entry.enabledChains]
          existing.isNanoLedger = entry.isNanoLedger
          continue
        }
        if (existing) existing.status = 'stale'
        connections.set(
          entry.origin,
          createConnection(
            profile,
            emit,
            entry.origin,
            entry.accounts,
            entry.enabledChains,
            entry.connected,
            entry.isNanoLedger,
            entry.id,
          ),
        )
      }
      const origins = new Set([
        ...before.keys(),
        ...parsed.connections.map((entry) => entry.origin),
      ])
      for (const origin of [...origins].sort()) {
        await emitDiff(
          emit,
          origin,
          before.get(origin) ?? baselineView(profile),
          connections.has(origin)
            ? view(connections.get(origin) as ConnectionState)
            : baselineView(profile),
        )
      }
    },
    snapshot() {
      assertNotDisposed()
      return {
        chains: [...registeredChains.values()],
        connections: [...connections]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([origin, connection]) => ({
            accounts: connection.accounts.map((account) => account.id),
            connected: connection.connected,
            enabledChains: [...connection.enabledChains],
            id: connection.handle.id,
            isNanoLedger: connection.isNanoLedger,
            origin,
          })),
        schemaVersion: 1,
      }
    },
    state(origin) {
      const connection = connections.get(origin)
      const currentAccounts = connection?.accounts ?? defaultAccounts(profile)
      return {
        accounts: currentAccounts.map((account) => account.id),
        chains: [...registeredChains.values()],
        connected: connection?.connected ?? false,
        enabledChains: [...(connection?.enabledChains ?? [])],
        isNanoLedger: connection?.isNanoLedger ?? profile.data.isNanoLedger,
        providerTarget: profile.data.providerTarget,
      }
    },
    validateSnapshot(snapshot) {
      parseSnapshot(snapshot, profile)
    },
  }

  return adapter
}

export declare namespace create {
  type Options<Id extends string = string> = {
    readonly profile: Profile.Definition<Id>
  }
  type ReturnType<Id extends string = string> = Instance<Id>
}

function defaultAccounts(profile: Pick<Profile.Definition, 'data'>) {
  return [profile.data.accounts[0] as Identity.Preset]
}

function getOrCreateConnection(
  connections: Map<string, ConnectionState>,
  profile: Profile.Definition,
  emit: CoreWallet.AdapterContext['emit'],
  origin: string,
) {
  let connection = connections.get(origin)
  if (!connection) {
    connection = createConnection(
      profile,
      emit,
      origin,
      defaultAccounts(profile),
      [],
      false,
      profile.data.isNanoLedger,
    )
    connections.set(origin, connection)
  }
  return connection
}

function createConnection(
  profile: Pick<Profile.Definition, 'data' | 'id'>,
  emit: CoreWallet.AdapterContext['emit'],
  origin: string,
  initialAccounts: readonly Identity.Preset[],
  initialEnabledChains: readonly string[],
  connected: boolean,
  isNanoLedger: boolean,
  id: string = crypto.randomUUID(),
): ConnectionState {
  const connection: ConnectionState = {
    accounts: [...initialAccounts],
    connected,
    enabledChains: [...initialEnabledChains],
    handle: undefined as never,
    isNanoLedger,
    status: 'active',
  }
  connection.handle = Object.freeze({
    async disconnect() {
      ensureActive(connection)
      if (!connection.connected) return
      connection.connected = false
      await emit({
        connectionId: connection.handle.id,
        data: { code: 4900, message: 'The provider is disconnected' },
        name: 'disconnect',
        origin,
      })
    },
    id,
    origin,
    async reconnect() {
      ensureActive(connection)
      if (connection.connected) return
      connection.connected = true
      await emit({
        connectionId: connection.handle.id,
        data: { chainIds: [...connection.enabledChains] },
        name: 'connect',
        origin,
      })
      if (connection.accounts.length > 0) {
        await emit({
          connectionId: connection.handle.id,
          data: {
            accounts: connection.accounts.map((account) => account.id),
            isNanoLedger: connection.isNanoLedger,
          },
          name: 'accountsChanged',
          origin,
        })
      }
    },
    async setAccounts(nextAccounts) {
      ensureActive(connection)
      if (!Array.isArray(nextAccounts) || nextAccounts.length === 0) {
        invalidParams('setAccounts')
      }
      const resolved: Identity.Preset[] = []
      const seen = new Set<string>()
      for (const account of nextAccounts) {
        Identity.assertPreset(account)
        const matching = profile.data.accounts.find(
          (candidate) => candidate.id === account.id,
        )
        if (!matching) {
          throw new UnauthorizedError(
            `Account ${account.id} is not part of wallet ${profile.id}`,
          )
        }
        if (seen.has(matching.id)) {
          throw new InvalidParamsError('Connection accounts must be unique')
        }
        seen.add(matching.id)
        resolved.push(matching)
      }
      const changed =
        connection.accounts.length !== resolved.length ||
        connection.accounts.some((account, index) => account.id !== resolved[index]?.id)
      connection.accounts = resolved
      if (changed && connection.connected) {
        await emit({
          connectionId: connection.handle.id,
          data: {
            accounts: connection.accounts.map((account) => account.id),
            isNanoLedger: connection.isNanoLedger,
          },
          name: 'accountsChanged',
          origin,
        })
      }
    },
    async setLedger(nextIsNanoLedger) {
      ensureActive(connection)
      if (typeof nextIsNanoLedger !== 'boolean') invalidParams('setLedger')
      if (connection.isNanoLedger === nextIsNanoLedger) return
      connection.isNanoLedger = nextIsNanoLedger
      if (connection.connected) {
        await emit({
          connectionId: connection.handle.id,
          data: {
            accounts: connection.accounts.map((account) => account.id),
            isNanoLedger: connection.isNanoLedger,
          },
          name: 'accountsChanged',
          origin,
        })
      }
    },
    walletId: profile.id,
  })
  return connection
}

function ensureActive(connection: ConnectionState) {
  if (connection.status === 'disposed') {
    throw new ConnectionDisposedError('This connection handle is disposed')
  }
  if (connection.status === 'stale') {
    throw new StaleConnectionError('This connection handle is stale')
  }
}

function getRegisteredChain(
  registeredChains: ReadonlyMap<string, Profile.Chain>,
  chainId: string,
): Profile.Chain {
  const chain = registeredChains.get(chainId)
  if (!chain) {
    throw new ChainNotRegisteredError(`There is no chain info for ${chainId}`)
  }
  return chain
}

function authorizeChainAccess(
  registeredChains: ReadonlyMap<string, Profile.Chain>,
  connection: ConnectionState | undefined,
  chainId: string,
  origin: string,
): { readonly chain: Profile.Chain; readonly connection: ConnectionState } {
  const chain = getRegisteredChain(registeredChains, chainId)
  if (!connection || connection.enabledChains.length === 0) {
    throw new UnauthorizedError(`Origin ${origin} has not enabled any Cosmos chain`)
  }
  if (!connection.connected) {
    throw new WalletDisconnectedError('The provider is disconnected')
  }
  if (!connection.enabledChains.includes(chainId)) {
    throw new UnauthorizedError(`Chain ${chainId} is not enabled for ${origin}`)
  }
  return { chain, connection }
}

function resolveSignerAccount(
  connection: ConnectionState,
  chain: Profile.Chain,
  signer: string,
): Identity.DerivedAccount {
  for (const preset of connection.accounts) {
    const derived = Identity.derive(preset, chain)
    if (derived.bech32Address === signer) return derived
  }
  throw new SignerMismatchError(
    `Signer ${signer} does not match any active account for ${chain.chainId}`,
  )
}

function mergeUnique(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(existing)
  const merged = [...existing]
  for (const item of incoming) {
    if (!seen.has(item)) {
      seen.add(item)
      merged.push(item)
    }
  }
  return merged
}

function view(connection: ConnectionState): ConnectionView {
  return {
    accounts: connection.accounts.map((account) => account.id),
    chainIds: [...connection.enabledChains],
    connected: connection.connected,
    connectionId: connection.handle.id,
    isNanoLedger: connection.isNanoLedger,
  }
}

function baselineView(profile: Pick<Profile.Definition, 'data'>): ConnectionView {
  return {
    accounts: [profile.data.accounts[0]?.id as string],
    chainIds: [],
    connected: false,
    isNanoLedger: profile.data.isNanoLedger,
  }
}

function stringListEqual(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length && left.every((item, index) => item === right[index])
  )
}

async function emitDiff(
  emit: CoreWallet.AdapterContext['emit'],
  origin: string,
  before: ConnectionView,
  after: ConnectionView,
) {
  const connectionId = after.connectionId ?? before.connectionId
  if (!after.connected) {
    if (before.connected) {
      await emit({
        ...(connectionId === undefined ? {} : { connectionId }),
        data: { code: 4900, message: 'The provider is disconnected' },
        name: 'disconnect',
        origin,
      })
    }
    return
  }
  if (!before.connected) {
    await emit({
      ...(connectionId === undefined ? {} : { connectionId }),
      data: { chainIds: after.chainIds },
      name: 'connect',
      origin,
    })
  } else if (!stringListEqual(before.chainIds, after.chainIds)) {
    await emit({
      ...(connectionId === undefined ? {} : { connectionId }),
      data: { chainIds: after.chainIds },
      name: 'chainChanged',
      origin,
    })
  }
  if (
    !stringListEqual(before.accounts, after.accounts) ||
    before.isNanoLedger !== after.isNanoLedger
  ) {
    await emit({
      ...(connectionId === undefined ? {} : { connectionId }),
      data: { accounts: after.accounts, isNanoLedger: after.isNanoLedger },
      name: 'accountsChanged',
      origin,
    })
  }
}
