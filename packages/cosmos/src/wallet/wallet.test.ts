import {
  type Request as CoreRequest,
  type Wallet as CoreWallet,
  Environment,
} from '@oallet/core'
import { expect, expectTypeOf, test } from 'vite-plus/test'

import type * as Connection from '../connection/exports.js'
import * as Errors from '../errors/exports.js'
import * as Identity from '../identity/exports.js'
import * as Signing from '../signing/exports.js'
import * as Wallet from './exports.js'

const osmosisChain = {
  bech32Prefix: 'osmo',
  chainId: 'osmosis-1',
  name: 'Osmosis',
} as const

const xplaChain = {
  algo: 'ethsecp256k1' as const,
  bech32Prefix: 'xpla',
  chainId: 'dimension_37-1',
  coinType: 60,
  name: 'XPLA',
} as const

function setup(options: { readonly isNanoLedger?: boolean } = {}) {
  const walletAdapter = Wallet.keplr({
    accounts: [Identity.alice, Identity.bob],
    chains: [osmosisChain, xplaChain],
    id: 'keplr',
    ...(options.isNanoLedger === undefined ? {} : { isNanoLedger: options.isNanoLedger }),
    name: 'Keplr',
    rdns: 'app.keplr',
  })
  const events: Array<{
    readonly connectionId?: string | undefined
    readonly name: CoreWallet.ProviderEventName
    readonly origin: string
    readonly data?: unknown
  }> = []
  const wrappedAdapter: Wallet.Instance<'keplr'> = {
    ...walletAdapter,
    bind(context) {
      walletAdapter.bind?.({
        async emit(event) {
          events.push({
            connectionId: event.connectionId,
            data: event.data,
            name: event.name,
            origin: event.origin,
          })
          await context.emit(event)
        },
      })
    },
  }
  const environment = Environment.create({
    wallets: [wrappedAdapter],
  })
  return { environment, events, wallet: environment.wallet('keplr') }
}

const sampleDirectDoc: Signing.DirectSignDoc = {
  accountNumber: '12',
  authInfoBytes: 'ChIKEgoKBXV4cGxhEgUxMDAwMBCA2gM=',
  bodyBytes: 'Cg0KC2Nvc21vcy50eC52MRIIdGVzdG1zZw==',
  chainId: 'dimension_37-1',
}

function sampleAminoDoc(chainId: string, denom: string): Signing.StdSignDoc {
  return {
    account_number: '12',
    chain_id: chainId,
    fee: { amount: [{ amount: '5000', denom }], gas: '200000' },
    memo: 'hello cosmos',
    msgs: [
      {
        type: 'cosmos-sdk/MsgSend',
        value: { amount: [{ amount: '10', denom }], from: 'alice', to: 'bob' },
      },
    ],
    sequence: '4',
  }
}

function isRequestHandle(value: unknown): value is { reject(): void } {
  return value !== null && typeof value === 'object' && 'reject' in value
}

test('enables chains interactively, returns Connection.Instance, and merges subsequent chain requests', async () => {
  const { environment, events, wallet } = setup()
  const firstEnable = environment.dispatch<null>({
    method: 'keplr_enable',
    origin: 'https://one.example',
    params: [['osmosis-1']],
    walletId: 'keplr',
  })

  const request = await wallet.requests.next('keplr_enable')
  expectTypeOf(request.method).toEqualTypeOf<'keplr_enable'>()
  expectTypeOf(request.params).toEqualTypeOf<readonly [chainIds: readonly string[]]>()
  expectTypeOf(request.data).toEqualTypeOf<{
    readonly accounts: readonly string[]
    readonly chainIds: readonly string[]
    readonly type: 'enable'
  }>()
  const connection = await request.approve()
  expectTypeOf(connection).toEqualTypeOf<Connection.Instance>()

  expect(connection.origin).toBe('https://one.example')
  expect(wallet.connections.get('https://one.example')).toBe(connection)
  await expect(firstEnable).resolves.toBeNull()
  expect(events.at(-1)).toMatchObject({
    name: 'connect',
    origin: 'https://one.example',
  })

  // Already-enabled chain returns immediately without prompting again.
  await expect(
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://one.example',
      params: [['osmosis-1']],
      walletId: 'keplr',
    }),
  ).resolves.toBeNull()

  // Enabling an additional chain prompts again and merges enabledChains.
  const secondEnable = environment.dispatch({
    method: 'keplr_enable',
    origin: 'https://one.example',
    params: [['dimension_37-1']],
    walletId: 'keplr',
  })
  const secondRequest = await wallet.requests.next('keplr_enable')
  await secondRequest.approve()
  await expect(secondEnable).resolves.toBeNull()

  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://one.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({
    algo: 'secp256k1',
    bech32Address: Identity.address(Identity.alice, osmosisChain),
    isKeystone: false,
    isNanoLedger: false,
    name: 'Alice',
  })

  const xplaKey = await environment.dispatch<Wallet.KeyResult>({
    method: 'keplr_getKey',
    origin: 'https://one.example',
    params: ['dimension_37-1'],
    walletId: 'keplr',
  })
  expect(xplaKey.algo).toBe('ethsecp256k1')
  expect(xplaKey.bech32Address).toBe(Identity.address(Identity.alice, xplaChain))
  expect(xplaKey.ethereumHexAddress).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')

  // Origins remain isolated.
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://two.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.UnauthorizedError)
})

test('fails unregistered chains before queueing and registers via experimentalSuggestChain', async () => {
  const { environment, wallet } = setup()

  const failPromise = environment.dispatch({
    method: 'keplr_enable',
    origin: 'https://app.example',
    params: [['cube_47-5']],
    walletId: 'keplr',
  })
  await expect(failPromise).rejects.toThrow('There is no chain info for cube_47-5')
  await expect(failPromise).rejects.toBeInstanceOf(Errors.ChainNotRegisteredError)

  const suggestRejection = environment.dispatch({
    method: 'keplr_experimentalSuggestChain',
    origin: 'https://app.example',
    params: [
      {
        bech32Config: { bech32PrefixAccAddr: 'xpla' },
        bip44: { coinType: 60 },
        chainId: 'cube_47-5',
        chainName: 'XPLA Testnet',
        features: ['eth-address-gen', 'eth-key-sign'],
      },
    ],
    walletId: 'keplr',
  })
  const rejectedRequest = await wallet.requests.next('keplr_experimentalSuggestChain')
  rejectedRequest.reject()
  await expect(suggestRejection).rejects.toMatchObject({ providerCode: 4001 })
  expect(wallet.chains.list().some((chain) => chain.chainId === 'cube_47-5')).toBe(false)

  const suggestApproval = environment.dispatch({
    method: 'keplr_experimentalSuggestChain',
    origin: 'https://app.example',
    params: [
      {
        bech32Config: { bech32PrefixAccAddr: 'xpla' },
        bip44: { coinType: 60 },
        chainId: 'cube_47-5',
        chainName: 'XPLA Testnet',
        features: ['eth-address-gen', 'eth-key-sign'],
      },
    ],
    walletId: 'keplr',
  })
  const approveRequest = await wallet.requests.next('keplr_experimentalSuggestChain')
  expectTypeOf(approveRequest.method).toEqualTypeOf<'keplr_experimentalSuggestChain'>()
  expect(approveRequest.data.chain).toEqual({
    algo: 'ethsecp256k1',
    bech32Prefix: 'xpla',
    chainId: 'cube_47-5',
    coinType: 60,
    name: 'XPLA Testnet',
  })
  await approveRequest.approve()
  await expect(suggestApproval).resolves.toBeNull()

  // Re-suggesting an existing chain returns immediately without prompting.
  await expect(
    environment.dispatch({
      method: 'keplr_experimentalSuggestChain',
      origin: 'https://app.example',
      params: [{ bech32Prefix: 'xpla', chainId: 'cube_47-5', coinType: 60 }],
      walletId: 'keplr',
    }),
  ).resolves.toBeNull()

  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://app.example',
      params: [['cube_47-5']],
      walletId: 'keplr',
    }),
  )
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['cube_47-5'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({
    algo: 'ethsecp256k1',
    bech32Address: Identity.address(Identity.alice, {
      algo: 'ethsecp256k1',
      bech32Prefix: 'xpla',
      coinType: 60,
    }),
  })
})

test('signs Direct and Amino payloads with real signatures and captures signOptions', async () => {
  const { environment, wallet } = setup()
  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://app.example',
      params: [['osmosis-1', 'dimension_37-1']],
      walletId: 'keplr',
    }),
  )

  const xplaSigner = Identity.address(Identity.alice, xplaChain)
  const osmoSigner = Identity.address(Identity.alice, osmosisChain)
  const signOptions: Signing.SignOptions = {
    disableBalanceCheck: true,
    preferNoSetFee: true,
    preferNoSetMemo: true,
  }

  const directPromise = environment.dispatch<Signing.DirectSignResponse>({
    method: 'keplr_signDirect',
    origin: 'https://app.example',
    params: ['dimension_37-1', xplaSigner, sampleDirectDoc, signOptions],
    walletId: 'keplr',
  })
  const directRequest = await wallet.requests.next('keplr_signDirect')
  expectTypeOf(directRequest.method).toEqualTypeOf<'keplr_signDirect'>()
  expectTypeOf(directRequest.approve()).toEqualTypeOf<
    Promise<Signing.DirectSignResponse>
  >()
  expect(directRequest.data).toMatchObject({
    algo: 'ethsecp256k1',
    chainId: 'dimension_37-1',
    isNanoLedger: false,
    signOptions,
    signer: xplaSigner,
    type: 'signDirect',
  })
  await directRequest.approve()
  const directResult = await directPromise
  expect(
    Signing.verifyDirectSignature(
      directResult.signed,
      directResult.signature,
      'ethsecp256k1',
    ),
  ).toBe(true)

  const aminoDoc = sampleAminoDoc('osmosis-1', 'uosmo')
  const aminoPromise = environment.dispatch<Signing.AminoSignResponse>({
    method: 'keplr_signAmino',
    origin: 'https://app.example',
    params: ['osmosis-1', osmoSigner, aminoDoc, { preferNoSetFee: false }],
    walletId: 'keplr',
  })
  const aminoRequest = await wallet.requests.next('keplr_signAmino')
  expectTypeOf(aminoRequest.method).toEqualTypeOf<'keplr_signAmino'>()
  expect(aminoRequest.data.signOptions).toEqual({ preferNoSetFee: false })
  await aminoRequest.approve()
  const aminoResult = await aminoPromise
  expect(
    Signing.verifyAminoSignature(aminoResult.signed, aminoResult.signature, 'secp256k1'),
  ).toBe(true)
})

test('rejects mismatched signer and malformed signDocs before requesting approval', async () => {
  const { environment, wallet } = setup()
  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://app.example',
      params: [['dimension_37-1']],
      walletId: 'keplr',
    }),
  )

  const bobXpla = Identity.address(Identity.bob, xplaChain)
  const mismatched = environment.dispatch({
    method: 'keplr_signDirect',
    origin: 'https://app.example',
    params: ['dimension_37-1', bobXpla, sampleDirectDoc],
    walletId: 'keplr',
  })
  const mismatchedObserved = await Promise.race([
    mismatched.catch((error: unknown) => error),
    wallet.requests.next('keplr_signDirect'),
  ])
  if (isRequestHandle(mismatchedObserved)) {
    mismatchedObserved.reject()
    throw new Error('Mismatched signer reached the approval queue')
  }
  expect(mismatchedObserved).toBeInstanceOf(Errors.SignerMismatchError)

  const aliceXpla = Identity.address(Identity.alice, xplaChain)
  const badSignDoc = environment.dispatch({
    method: 'keplr_signDirect',
    origin: 'https://app.example',
    params: ['dimension_37-1', aliceXpla, { ...sampleDirectDoc, chainId: 'osmosis-1' }],
    walletId: 'keplr',
  })
  const badObserved = await Promise.race([
    badSignDoc.catch((error: unknown) => error),
    wallet.requests.next('keplr_signDirect'),
  ])
  if (isRequestHandle(badObserved)) {
    badObserved.reject()
    throw new Error('Malformed SignDoc reached the approval queue')
  }
  expect(badObserved).toBeInstanceOf(Errors.InvalidParamsError)
})

test('enforces isNanoLedger mode for Direct vs Amino signing and emits accountsChanged on toggle', async () => {
  const { environment, events, wallet } = setup({ isNanoLedger: true })
  const enablePromise = environment.dispatch({
    method: 'keplr_enable',
    origin: 'https://app.example',
    params: [['dimension_37-1']],
    walletId: 'keplr',
  })
  const connection = await (await wallet.requests.next('keplr_enable')).approve()
  await enablePromise

  const ledgerKey = await environment.dispatch<Wallet.KeyResult>({
    method: 'keplr_getKey',
    origin: 'https://app.example',
    params: ['dimension_37-1'],
    walletId: 'keplr',
  })
  expect(ledgerKey.isNanoLedger).toBe(true)

  await expect(
    environment.dispatch({
      method: 'keplr_signDirect',
      origin: 'https://app.example',
      params: ['dimension_37-1', ledgerKey.bech32Address, sampleDirectDoc],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.LedgerDirectUnsupportedError)

  const aminoDoc = sampleAminoDoc('dimension_37-1', 'axpla')
  const aminoResponse = wallet.autoApprove(() =>
    environment.dispatch<Signing.AminoSignResponse>({
      method: 'keplr_signAmino',
      origin: 'https://app.example',
      params: ['dimension_37-1', ledgerKey.bech32Address, aminoDoc],
      walletId: 'keplr',
    }),
  )
  await expect(aminoResponse).resolves.toMatchObject({
    signed: aminoDoc,
  })
  expect(
    Signing.verifyAminoSignature(
      (await aminoResponse).signed,
      (await aminoResponse).signature,
      'ethsecp256k1',
    ),
  ).toBe(true)

  await connection.setLedger(false)
  expect(events.at(-1)).toMatchObject({
    data: { accounts: ['alice'], isNanoLedger: false },
    name: 'accountsChanged',
    origin: 'https://app.example',
  })

  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['dimension_37-1'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({ isNanoLedger: false })

  await expect(
    wallet.autoApprove(() =>
      environment.dispatch({
        method: 'keplr_signDirect',
        origin: 'https://app.example',
        params: ['dimension_37-1', ledgerKey.bech32Address, sampleDirectDoc],
        walletId: 'keplr',
      }),
    ),
  ).resolves.toMatchObject({ signed: sampleDirectDoc })
})

test('switches active accounts via setAccounts, handles disconnect/reconnect/disable, and snapshot/restore/reset', async () => {
  const { environment, events, wallet } = setup()
  const enablePromise = environment.dispatch({
    method: 'keplr_enable',
    origin: 'https://app.example',
    params: [['osmosis-1', 'dimension_37-1']],
    walletId: 'keplr',
  })
  const connection = await (await wallet.requests.next('keplr_enable')).approve()
  await enablePromise

  await connection.setAccounts([Identity.bob])
  expect(events.at(-1)).toMatchObject({
    data: { accounts: ['bob'], isNanoLedger: false },
    name: 'accountsChanged',
    origin: 'https://app.example',
  })
  await expect(
    environment.dispatch({
      method: 'keplr_getAccounts',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).resolves.toEqual([
    {
      address: Identity.address(Identity.bob, osmosisChain),
      algo: 'secp256k1',
      pubkey: Identity.derive(Identity.bob, osmosisChain).pubKeyBase64,
    },
  ])

  const bobSnapshot = await environment.snapshot()

  // Disconnect disables calls with WalletDisconnectedError until reconnect.
  await connection.disconnect()
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.WalletDisconnectedError)
  await connection.reconnect()
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({ name: 'Bob' })

  // Suggest an extra chain before testing reset and restore.
  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_experimentalSuggestChain',
      origin: 'https://app.example',
      params: [{ bech32Prefix: 'fetch', chainId: 'fetchhub-4' }],
      walletId: 'keplr',
    }),
  )
  const suggestedSnapshot = await environment.snapshot()

  await environment.reset()
  expect(wallet.chains.list().some((chain) => chain.chainId === 'fetchhub-4')).toBe(false)
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.UnauthorizedError)

  await environment.restore(suggestedSnapshot)
  expect(wallet.chains.list().some((chain) => chain.chainId === 'fetchhub-4')).toBe(true)
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({ name: 'Bob' })

  // Partial disable keeps remaining chains; disabling last disconnects and clears authorization.
  await environment.dispatch({
    method: 'keplr_disable',
    origin: 'https://app.example',
    params: [['osmosis-1']],
    walletId: 'keplr',
  })
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['osmosis-1'],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.UnauthorizedError)
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['dimension_37-1'],
      walletId: 'keplr',
    }),
  ).resolves.toMatchObject({ name: 'Bob' })

  await environment.dispatch({
    method: 'keplr_disable',
    origin: 'https://app.example',
    walletId: 'keplr',
  })
  await expect(
    environment.dispatch({
      method: 'keplr_getKey',
      origin: 'https://app.example',
      params: ['dimension_37-1'],
      walletId: 'keplr',
    }),
  ).rejects.toBeInstanceOf(Errors.UnauthorizedError)

  await environment.restore(bobSnapshot)
  await environment.dispose()
  await expect(connection.setAccounts([Identity.alice])).rejects.toBeInstanceOf(
    Errors.ConnectionDisposedError,
  )
})

test('invalidates connection handles removed by restore and allows dynamic chain controls', async () => {
  const { environment, wallet } = setup()
  const emptySnapshot = await environment.snapshot()

  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://app.example',
      params: [['osmosis-1']],
      walletId: 'keplr',
    }),
  )
  const connection = wallet.connections.get('https://app.example')

  wallet.chains.add({ bech32Prefix: 'inj', chainId: 'injective-1', coinType: 60 })
  expect(wallet.chains.list().some((chain) => chain.chainId === 'injective-1')).toBe(true)
  await wallet.chains.remove('injective-1')
  expect(wallet.chains.list().some((chain) => chain.chainId === 'injective-1')).toBe(
    false,
  )

  await environment.restore(emptySnapshot)
  await expect(connection.setAccounts([Identity.bob])).rejects.toBeInstanceOf(
    Errors.StaleConnectionError,
  )
})

test('disconnects when removing the last enabled chain and emits chainChanged otherwise', async () => {
  const { environment, events, wallet } = setup()

  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://single.example',
      params: [['osmosis-1']],
      walletId: 'keplr',
    }),
  )
  await wallet.autoApprove(() =>
    environment.dispatch({
      method: 'keplr_enable',
      origin: 'https://multi.example',
      params: [['osmosis-1', 'dimension_37-1']],
      walletId: 'keplr',
    }),
  )
  events.length = 0

  await wallet.chains.remove('osmosis-1')

  expect(events).toEqual([
    {
      connectionId: wallet.connections.get('https://multi.example').id,
      data: { chainIds: ['dimension_37-1'] },
      name: 'chainChanged',
      origin: 'https://multi.example',
    },
    {
      connectionId: wallet.connections.get('https://single.example').id,
      data: { code: 4900, message: 'The provider is disconnected' },
      name: 'disconnect',
      origin: 'https://single.example',
    },
  ])

  const snapshot = (await environment.snapshot()) as unknown as {
    readonly wallets: Record<
      string,
      {
        readonly connections: readonly {
          readonly connected: boolean
          readonly enabledChains: readonly string[]
          readonly origin: string
        }[]
      }
    >
  }
  const byOrigin = new Map(
    (snapshot.wallets.keplr?.connections ?? []).map((entry) => [entry.origin, entry]),
  )
  expect(byOrigin.get('https://single.example')).toMatchObject({
    connected: false,
    enabledChains: [],
  })
  expect(byOrigin.get('https://multi.example')).toMatchObject({
    connected: true,
    enabledChains: ['dimension_37-1'],
  })
})

test('narrows environment.wallet(id) by literal Cosmos wallet id without casts', async () => {
  const cosmosWallet = Wallet.keplr({
    accounts: [Identity.alice],
    chains: [osmosisChain],
    id: 'keplr-cosmos',
    name: 'Keplr Cosmos',
  })
  const environment = Environment.create({
    wallets: [cosmosWallet],
  })
  const wallet = environment.wallet('keplr-cosmos')

  expectTypeOf(wallet.profile.id).toEqualTypeOf<'keplr-cosmos'>()
  expectTypeOf(wallet.chains).toEqualTypeOf<Wallet.ChainControls>()
  expectTypeOf(wallet.connections).toEqualTypeOf<Connection.Collection>()
  expect(wallet.chains.list().map((chain) => chain.chainId)).toEqual(['osmosis-1'])

  const pendingRequest = environment.dispatch({
    method: 'keplr_signDirect',
    origin: 'https://app.example',
    params: [
      'osmosis-1',
      Identity.address(Identity.alice, osmosisChain),
      {
        accountNumber: '1',
        authInfoBytes: 'AQI=',
        bodyBytes: 'AwQ=',
        chainId: 'osmosis-1',
      },
    ],
    walletId: 'keplr-cosmos',
  })
  await expect(pendingRequest).rejects.toBeInstanceOf(Errors.UnauthorizedError)
  const typedNext = wallet.requests.next('keplr_signDirect')
  expectTypeOf(typedNext).toEqualTypeOf<
    Promise<CoreRequest.HandleFor<Wallet.RequestDefinitions, 'keplr_signDirect'>>
  >()
  void typedNext.catch(() => undefined)
  await environment.dispose()
})
