import { Environment, Profile, type Wallet } from '@oallet/core'
import * as Cosmos from '@oallet/cosmos'
import { chromium, devices } from '@playwright/test'
import { expect, test, vi } from 'vite-plus/test'

import { DeliveryError, InvalidRequestError } from '../errors/errors.js'
import * as Browser from './exports.js'

const solanaAccount = {
  address: '11111111111111111111111111111111',
  chains: ['solana:localnet'],
  features: ['solana:signMessage', 'solana:signTransaction'],
  publicKey: Array<number>(32).fill(0),
}

function solanaEnvironment(prepare: Wallet.Adapter['prepare'], canSend = false) {
  const features = [
    ...solanaAccount.features,
    ...(canSend ? ['solana:signAndSendTransaction'] : []),
  ]
  const adapter: Wallet.Adapter = {
    prepare,
    profile: Profile.define({
      data: { chains: ['solana:localnet'] },
      id: 'solana-wallet',
      kind: 'solana:keypair',
      name: 'Solana Wallet',
    }),
    reset() {},
    restore() {},
    snapshot: () => null,
    state: () => ({ accounts: [{ ...solanaAccount, features }], features }),
    validateSnapshot() {},
  }
  return Environment.create({ wallets: [adapter] })
}

test('bridges Wallet Standard transaction signing with and without a chain', async () => {
  const requests: Wallet.Input[] = []
  const environment = solanaEnvironment((input) => {
    requests.push(input)
    if (input.method === 'standard:connect') {
      return { type: 'return', value: [solanaAccount] }
    }
    return { type: 'return', value: [{ signedTransaction: [4, 5, 6] }] }
  })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  try {
    await context.route('https://app.example/**', (route) =>
      route.fulfill({
        body: '<!doctype html><title>Fixture</title>',
        contentType: 'text/html',
      }),
    )
    await Browser.attach({ context, environment })
    const page = await context.newPage()
    await page.goto('https://app.example/')
    const signed = await page.evaluate(async () => {
      type Account = { readonly address: string }
      type StandardWallet = {
        readonly features: {
          readonly 'standard:connect': { connect(): Promise<{ accounts: Account[] }> }
          readonly 'solana:signTransaction': {
            signTransaction(input: {
              account: Account
              chain?: string
              transaction: Uint8Array
            }): Promise<{ signedTransaction: Uint8Array }[]>
          }
        }
      }
      let wallet: StandardWallet | undefined
      window.dispatchEvent(
        new CustomEvent('wallet-standard:app-ready', {
          detail: {
            register(value: StandardWallet) {
              wallet = value
            },
          },
        }),
      )
      if (!wallet) throw new Error('Wallet was not discovered')
      if ('solana:signAndSendTransaction' in wallet.features)
        throw new Error('Signing-only wallet advertised sending')
      const { accounts } = await wallet.features['standard:connect'].connect()
      const account = accounts[0]
      if (!account) throw new Error('Wallet returned no accounts')
      const outputs: number[][] = []
      for (const chain of [undefined, 'solana:localnet']) {
        const [output] = await wallet.features['solana:signTransaction'].signTransaction({
          account,
          ...(chain === undefined ? {} : { chain }),
          transaction: new Uint8Array([1, 2, 3]),
        })
        if (!output) throw new Error('Wallet returned no transaction')
        outputs.push([...output.signedTransaction])
      }
      return outputs
    })

    expect(signed).toEqual([
      [4, 5, 6],
      [4, 5, 6],
    ])
    expect(
      requests
        .filter(({ method }) => method === 'solana:signTransaction')
        .map(({ params }) => params),
    ).toEqual([
      [{ address: solanaAccount.address, transaction: [1, 2, 3] }],
      [
        {
          address: solanaAccount.address,
          chain: 'solana:localnet',
          transaction: [1, 2, 3],
        },
      ],
    ])
  } finally {
    await context.close()
    await browser.close()
    await environment.dispose()
  }
}, 30_000)

test('notifies discovered wallets when authorized accounts arrive after registration and reload', async () => {
  const environment = solanaEnvironment(() => ({ type: 'return', value: null }))
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  let releaseRegistration = () => {}
  let registration = Promise.resolve()
  const exposeBinding = context.exposeBinding.bind(context)
  const spy = vi.spyOn(context, 'exposeBinding').mockImplementation((name, callback) =>
    exposeBinding(name, async (source, payload) => {
      const result = await callback(source, payload)
      if (payload.type === 'register') await registration
      return result
    }),
  )
  try {
    await context.route('https://app.example/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><script>
        window.observed = { initial: [], changes: [] };
        window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', {
          detail: { register(wallet) {
            window.observed.initial = wallet.accounts.map(account => account.address);
            wallet.features['standard:events'].on('change', ({ accounts }) => {
              window.observed.changes.push(accounts.map(account => account.address));
            });
          } }
        }));
      </script>`,
      }),
    )
    await Browser.attach({ context, environment })
    const page = await context.newPage()
    for (const reload of [false, true]) {
      registration = new Promise<void>((resolve) => {
        releaseRegistration = resolve
      })
      if (reload) await page.reload()
      else await page.goto('https://app.example/')
      const observed = () =>
        page.evaluate(
          () =>
            (
              window as typeof window & {
                observed: { initial: string[]; changes: string[][] }
              }
            ).observed,
        )
      expect(await observed()).toEqual({ initial: [], changes: [] })
      releaseRegistration()
      await expect.poll(observed).toEqual({
        initial: [],
        changes: [[solanaAccount.address]],
      })
    }
  } finally {
    releaseRegistration()
    spy.mockRestore()
    await context.close()
    await browser.close()
    await environment.dispose()
  }
}, 30_000)

test('announces a provider when the initial document lacks crypto.randomUUID', async () => {
  const profile = Profile.define({
    data: {},
    id: 'wallet',
    kind: 'eip155:eoa',
    name: 'Oallet Test Wallet',
    rdns: 'app.example.wallet',
  })
  const adapter: Wallet.Adapter = {
    profile,
    prepare() {
      return { type: 'return', value: null }
    },
    reset() {},
    restore() {},
    snapshot: () => null,
    validateSnapshot() {},
  }
  const environment = Environment.create({ wallets: [adapter] })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext(devices['Desktop Chrome'])
  const pageErrors: Error[] = []
  context.on('page', (page) => {
    page.on('pageerror', (error) => pageErrors.push(error))
  })
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    const uuid = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) =>
            resolve(event.detail.info.uuid)) as EventListener)
          window.dispatchEvent(new Event('eip6963:requestProvider'))
        }),
    )

    expect(uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(pageErrors).toEqual([])
  } finally {
    await context.close()
    await browser.close()
  }
}, 30_000)

test('announces an EIP-6963 provider before app code and bridges requests to the controller', async () => {
  const origins: string[] = []
  const profile = Profile.define({
    data: {},
    id: 'wallet',
    kind: 'eip155:eoa',
    name: 'Oallet Test Wallet',
    rdns: 'app.example.wallet',
  })
  const adapter: Wallet.Adapter = {
    profile,
    prepare(input) {
      origins.push(input.origin)
      if (input.method === 'eth_chainId') return { type: 'return', value: '0x7a69' }
      return {
        type: 'interactive',
        approve: () => ['0x0000000000000000000000000000000000000001'],
        data: { type: 'connect' },
      }
    },
    reset() {},
    restore() {},
    snapshot: () => null,
    validateSnapshot() {},
  }
  const environment = Environment.create({ wallets: [adapter] })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    const result = page.evaluate(async () => {
      const detail = await new Promise<{
        info: { name: string; rdns: string }
        provider: { request(input: { method: string }): Promise<unknown> }
      }>((resolve) => {
        window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) => {
          resolve(event.detail)
        }) as EventListener)
        window.dispatchEvent(new Event('eip6963:requestProvider'))
      })
      Object.assign(window, { __oalletTestProvider: detail.provider })
      return {
        accounts: await detail.provider.request({ method: 'eth_requestAccounts' }),
        name: detail.info.name,
        rdns: detail.info.rdns,
      }
    })
    const request = await environment
      .wallet('wallet')
      .requests.next('eth_requestAccounts')
    await request.approve()

    await expect(result).resolves.toEqual({
      accounts: ['0x0000000000000000000000000000000000000001'],
      name: 'Oallet Test Wallet',
      rdns: 'app.example.wallet',
    })
    expect(origins).toEqual(['https://app.example'])

    const rejected = page.evaluate(async () => {
      const provider = (
        window as typeof window & {
          __oalletTestProvider: {
            request(input: { method: string }): Promise<unknown>
          }
        }
      ).__oalletTestProvider
      try {
        await provider.request({ method: 'personal_sign' })
        return null
      } catch (error) {
        return {
          code: (error as Error & { code?: number }).code,
          message: (error as Error).message,
        }
      }
    })
    const signRequest = await environment.wallet('wallet').requests.next('personal_sign')
    signRequest.reject({ code: 4001, message: 'User rejected signing' })

    await expect(rejected).resolves.toEqual({
      code: 4001,
      message: 'User rejected signing',
    })

    const abandoned = page
      .evaluate(() => {
        const provider = (
          window as typeof window & {
            __oalletTestProvider: {
              request(input: { method: string }): Promise<unknown>
            }
          }
        ).__oalletTestProvider
        return provider.request({ method: 'personal_sign' })
      })
      .catch((error: unknown) => error)
    const abandonedRequest = await environment
      .wallet('wallet')
      .requests.next('personal_sign')

    await page.reload()

    expect(abandonedRequest.status).toBe('cancelled')
    await expect(abandonedRequest.approve()).rejects.toBeInstanceOf(
      Environment.RequestExpiredError,
    )
    await expect(abandoned).resolves.toBeInstanceOf(Error)
  } finally {
    await context.close()
    await browser.close()
  }
}, 30_000)

test('keeps the provider session active across same-document history navigation', async () => {
  const profile = Profile.define({
    data: {},
    id: 'wallet',
    kind: 'eip155:eoa',
    name: 'Oallet Test Wallet',
  })
  const adapter: Wallet.Adapter = {
    profile,
    prepare(input) {
      if (input.method === 'eth_chainId') return { type: 'return', value: '0x1' }
      return { type: 'return', value: null }
    },
    reset() {},
    restore() {},
    snapshot: () => null,
    validateSnapshot() {},
  }
  const environment = Environment.create({ wallets: [adapter] })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    await page.evaluate(async () => {
      const detail = await new Promise<{
        provider: { request(input: { method: string }): Promise<unknown> }
      }>((resolve) => {
        window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) => {
          resolve(event.detail)
        }) as EventListener)
        window.dispatchEvent(new Event('eip6963:requestProvider'))
      })
      Object.assign(window, { __oalletTestProvider: detail.provider })
      history.pushState(null, '', '/settings')
    })
    await page.waitForURL('https://app.example/settings')

    await expect(
      page.evaluate(() =>
        (
          window as typeof window & {
            __oalletTestProvider: {
              request(input: { method: string }): Promise<unknown>
            }
          }
        ).__oalletTestProvider.request({ method: 'eth_chainId' }),
      ),
    ).resolves.toBe('0x1')
  } finally {
    await context.close()
    await browser.close()
  }
}, 30_000)

test('delivers controller account changes to the active provider', async () => {
  type Controls = {
    readonly connection: {
      setAccounts(accounts: readonly string[]): Promise<void>
    }
  }
  let emit: (event: {
    readonly data: readonly string[]
    readonly name: 'accountsChanged'
    readonly origin: string
  }) => Promise<void>
  const profile = Profile.define({
    data: {},
    id: 'wallet',
    kind: 'eip155:eoa',
    name: 'Oallet Test Wallet',
  })
  const controls: Controls = {
    connection: {
      setAccounts(accounts) {
        return emit({
          data: accounts,
          name: 'accountsChanged',
          origin: 'https://app.example',
        })
      },
    },
  }
  const adapter: Wallet.Adapter<Controls> = {
    controls,
    bind(context) {
      emit = context.emit
    },
    profile,
    prepare(input) {
      if (input.method === 'eth_chainId') return { type: 'return', value: '0x1' }
      return {
        type: 'interactive',
        approve: () => ['0x0000000000000000000000000000000000000001'],
        data: { type: 'connect' },
      }
    },
    reset() {},
    restore() {},
    snapshot: () => null,
    state: () => ({ accounts: [], chainId: '0x1', connected: true }),
    validateSnapshot() {},
  }
  const environment = Environment.create({ wallets: [adapter] })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    const connect = page.evaluate(async () => {
      const detail = await new Promise<{
        provider: {
          on(event: string, listener: (value: unknown) => void): void
          request(input: { method: string }): Promise<unknown>
        }
      }>((resolve) => {
        window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) => {
          resolve(event.detail)
        }) as EventListener)
        window.dispatchEvent(new Event('eip6963:requestProvider'))
      })
      const events: unknown[] = []
      detail.provider.on('accountsChanged', (accounts) => events.push(accounts))
      Object.assign(window, { __oalletTestEvents: events })
      return detail.provider.request({ method: 'eth_requestAccounts' })
    })
    await (
      await environment.wallet('wallet').requests.next('eth_requestAccounts')
    ).approve()
    await connect

    await environment
      .wallet('wallet')
      .connection.setAccounts(['0x0000000000000000000000000000000000000002'])

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as typeof window & { __oalletTestEvents: readonly unknown[] })
              .__oalletTestEvents,
        ),
      )
      .toEqual([['0x0000000000000000000000000000000000000002']])
    expect(environment.trace.events.map((event) => event.type)).toContain(
      'provider.eventDelivered',
    )

    await page.evaluate(() => {
      delete (
        globalThis as typeof globalThis & {
          __oallet_emit_v1__?: unknown
        }
      ).__oallet_emit_v1__
    })

    await expect(
      environment
        .wallet('wallet')
        .connection.setAccounts(['0x0000000000000000000000000000000000000003']),
    ).rejects.toBeInstanceOf(DeliveryError)
    expect(environment.trace.events.at(-1)?.type).toBe('provider.deliveryFailed')
  } finally {
    await context.close()
    await browser.close()
  }
}, 30_000)

test('bridges sign-and-send options, batches, signature bytes, and failures', async () => {
  const requests: Wallet.Input[] = []
  let output: import('@oallet/core').Json.Value = [
    { signature: Array<number>(64).fill(17) },
    { signature: Array<number>(64).fill(29) },
  ]
  let rpcFailure = false
  const environment = solanaEnvironment((input) => {
    if (input.method === 'standard:connect')
      return {
        type: 'return',
        value: [
          {
            ...solanaAccount,
            features: [...solanaAccount.features, 'solana:signAndSendTransaction'],
          },
        ],
      }
    requests.push(input)
    if (rpcFailure)
      throw Object.assign(new Error('RPC unavailable'), { providerCode: -32000 })
    return { type: 'return', value: output }
  }, true)
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  try {
    await context.route('https://app.example/**', (route) =>
      route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
    )
    await Browser.attach({ context, environment })
    const page = await context.newPage()
    await page.goto('https://app.example/')
    const send = () =>
      page.evaluate(async () => {
        type Account = { address: string; features: string[] }
        type StandardWallet = {
          features: {
            'standard:connect': { connect(): Promise<{ accounts: Account[] }> }
            'solana:signAndSendTransaction': {
              version: string
              supportedTransactionVersions: ('legacy' | 0)[]
              signAndSendTransaction(
                ...inputs: {
                  account: Account
                  chain: string
                  transaction: Uint8Array
                  options?: {
                    commitment?: 'confirmed'
                    preflightCommitment?: 'processed'
                    minContextSlot?: number
                    maxRetries?: number
                    skipPreflight?: boolean
                  }
                }[]
              ): Promise<{ signature: Uint8Array }[]>
            }
          }
        }
        let wallet: StandardWallet | undefined
        window.dispatchEvent(
          new CustomEvent('wallet-standard:app-ready', {
            detail: {
              register(value: StandardWallet) {
                wallet = value
              },
            },
          }),
        )
        if (!wallet) throw new Error('Wallet was not discovered')
        const feature = wallet.features['solana:signAndSendTransaction']
        const { accounts } = await wallet.features['standard:connect'].connect()
        const account = accounts[0]
        if (!account) throw new Error('No account')
        try {
          const outputs = await feature.signAndSendTransaction(
            {
              account,
              chain: 'solana:localnet',
              transaction: new Uint8Array([1, 2, 3]),
              options: {
                commitment: 'confirmed',
                preflightCommitment: 'processed',
                minContextSlot: 9,
                maxRetries: 0,
                skipPreflight: false,
              },
            },
            { account, chain: 'solana:localnet', transaction: new Uint8Array([4, 5, 6]) },
          )
          return {
            version: feature.version,
            versions: feature.supportedTransactionVersions,
            accountFeatures: account.features,
            signatures: outputs.map(({ signature }) => ({
              bytes: [...signature],
              isBytes: signature instanceof Uint8Array,
            })),
          }
        } catch (error) {
          return {
            error: (error as Error).message,
            code: (error as { code?: number }).code,
          }
        }
      })
    expect(await send()).toEqual({
      version: '1.0.0',
      versions: ['legacy', 0],
      accountFeatures: [...solanaAccount.features, 'solana:signAndSendTransaction'],
      signatures: [
        { bytes: Array<number>(64).fill(17), isBytes: true },
        { bytes: Array<number>(64).fill(29), isBytes: true },
      ],
    })
    expect(requests[0]?.params).toEqual([
      {
        address: solanaAccount.address,
        chain: 'solana:localnet',
        transaction: [1, 2, 3],
        options: {
          commitment: 'confirmed',
          preflightCommitment: 'processed',
          minContextSlot: 9,
          maxRetries: 0,
          skipPreflight: false,
        },
      },
      {
        address: solanaAccount.address,
        chain: 'solana:localnet',
        transaction: [4, 5, 6],
      },
    ])
    for (const malformed of [
      [],
      [{ signature: [1] }, { signature: [2] }],
      [
        { signature: Array<number>(64).fill(256) },
        { signature: Array<number>(64).fill(0) },
      ],
    ]) {
      output = malformed
      expect(await send()).toMatchObject({
        error: expect.stringContaining('invalid Solana transaction signature'),
      })
    }
    rpcFailure = true
    expect(await send()).toMatchObject({ error: 'RPC unavailable', code: -32000 })
  } finally {
    await context.close()
    await browser.close()
    await environment.dispose()
  }
}, 30_000)

test('exposes Cosmos window.keplr alongside same-rdns EIP-6963 provider, signs Direct and Amino, enforces Ledger, and persists across reload', async () => {
  const evmProfile = Profile.define({
    data: {},
    id: 'keplr-evm',
    kind: 'eip155:eoa',
    name: 'Keplr EVM',
    rdns: 'app.keplr',
  })
  const evmAdapter: Wallet.Adapter = {
    profile: evmProfile,
    prepare(input) {
      if (input.method === 'eth_chainId') return { type: 'return', value: '0x1' }
      return { type: 'return', value: ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'] }
    },
    reset() {},
    restore() {},
    snapshot: () => null,
    state: () => ({ accounts: [], chainId: '0x1', connected: true }),
    validateSnapshot() {},
  }
  const cosmosAdapter = Cosmos.Wallet.keplr({
    accounts: [Cosmos.Identity.alice, Cosmos.Identity.bob],
    chains: [
      { bech32Prefix: 'osmo', chainId: 'osmosis-1', name: 'Osmosis' },
      {
        algo: 'ethsecp256k1',
        bech32Prefix: 'xpla',
        chainId: 'dimension_37-1',
        coinType: 60,
        name: 'XPLA',
      },
    ],
    id: 'keplr-cosmos',
    name: 'Keplr',
    providerTarget: 'keplr',
    rdns: 'app.keplr',
  })
  const environment = Environment.create({
    wallets: [evmAdapter, cosmosAdapter],
  })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    const surfaceCheck = await page.evaluate(async () => {
      const eip6963 = await new Promise<{ rdns: string; name: string }>((resolve) => {
        window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) => {
          resolve(event.detail.info)
        }) as EventListener)
        window.dispatchEvent(new Event('eip6963:requestProvider'))
      })
      const win = window as typeof window & {
        getOfflineSigner?: unknown
        getOfflineSignerAuto?: unknown
        getOfflineSignerOnlyAmino?: unknown
        keplr?: {
          enable(chainIds: string | string[]): Promise<void>
        }
      }
      let unknownChainMessage = ''
      try {
        await win.keplr?.enable('cube_47-5')
      } catch (error) {
        unknownChainMessage = error instanceof Error ? error.message : String(error)
      }
      return {
        eip6963,
        hasAutoSigner: typeof win.getOfflineSignerAuto === 'function',
        hasKeplr: Boolean(win.keplr),
        hasOnlyAminoSigner: typeof win.getOfflineSignerOnlyAmino === 'function',
        hasSigner: typeof win.getOfflineSigner === 'function',
        unknownChainMessage,
      }
    })

    expect(surfaceCheck.eip6963).toMatchObject({
      name: 'Keplr EVM',
      rdns: 'app.keplr',
    })
    expect(surfaceCheck.hasKeplr).toBe(true)
    expect(surfaceCheck.hasSigner).toBe(true)
    expect(surfaceCheck.hasOnlyAminoSigner).toBe(true)
    expect(surfaceCheck.hasAutoSigner).toBe(true)
    expect(surfaceCheck.unknownChainMessage).toContain(
      'There is no chain info for cube_47-5',
    )

    const suggestPromise = page.evaluate(async () => {
      const win = window as typeof window & {
        keplr: { experimentalSuggestChain(info: unknown): Promise<void> }
      }
      await win.keplr.experimentalSuggestChain({
        bech32Config: { bech32PrefixAccAddr: 'xpla' },
        bip44: { coinType: 60 },
        chainId: 'cube_47-5',
        chainName: 'XPLA Testnet',
        features: ['eth-address-gen', 'eth-key-sign'],
      })
    })
    const cosmosWallet = environment.wallet('keplr-cosmos')
    await (await cosmosWallet.requests.next('keplr_experimentalSuggestChain')).approve()
    await suggestPromise

    const enablePromise = page.evaluate(async () => {
      const win = window as typeof window & {
        keplr: {
          enable(chainIds: string[]): Promise<void>
          getKey(chainId: string): Promise<{
            address: Uint8Array
            algo: string
            bech32Address: string
            ethereumHexAddress?: string
            isNanoLedger: boolean
            name: string
            pubKey: Uint8Array
          }>
        }
      }
      await win.keplr.enable(['osmosis-1', 'dimension_37-1', 'cube_47-5'])
      const key = await win.keplr.getKey('dimension_37-1')
      return {
        addressLength: key.address.length,
        algo: key.algo,
        bech32Address: key.bech32Address,
        ethereumHexAddress: key.ethereumHexAddress,
        isAddressUint8: key.address instanceof Uint8Array,
        isNanoLedger: key.isNanoLedger,
        isPubKeyUint8: key.pubKey instanceof Uint8Array,
        name: key.name,
        pubKeyLength: key.pubKey.length,
      }
    })
    const connection = await (await cosmosWallet.requests.next('keplr_enable')).approve()
    const xplaKey = await enablePromise

    expect(xplaKey).toEqual({
      addressLength: 20,
      algo: 'ethsecp256k1',
      bech32Address: Cosmos.Identity.address(Cosmos.Identity.alice, {
        algo: 'ethsecp256k1',
        bech32Prefix: 'xpla',
        coinType: 60,
      }),
      ethereumHexAddress: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      isAddressUint8: true,
      isNanoLedger: false,
      isPubKeyUint8: true,
      name: 'Alice',
      pubKeyLength: 33,
    })

    const directPromise = page.evaluate(
      async ({ signer }) => {
        const win = window as typeof window & {
          keplr: {
            signDirect(
              chainId: string,
              signer: string,
              signDoc: {
                accountNumber: bigint
                authInfoBytes: Uint8Array
                bodyBytes: Uint8Array
                chainId: string
              },
              signOptions?: Record<string, boolean>,
            ): Promise<{
              signature: Cosmos.Signing.StdSignature
              signed: {
                accountNumber: bigint
                authInfoBytes: Uint8Array
                bodyBytes: Uint8Array
                chainId: string
              }
            }>
          }
        }
        const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
        const result = await win.keplr.signDirect(
          'dimension_37-1',
          signer,
          {
            accountNumber: 12n,
            authInfoBytes: Uint8Array.from([1, 2]),
            bodyBytes: Uint8Array.from([3, 4]),
            chainId: 'dimension_37-1',
          },
          { preferNoSetFee: true },
        )
        return {
          accountNumberIsBigInt: typeof result.signed.accountNumber === 'bigint',
          accountNumberString: result.signed.accountNumber.toString(),
          authInfoIsUint8: result.signed.authInfoBytes instanceof Uint8Array,
          authInfoBase64: toB64(result.signed.authInfoBytes),
          bodyIsUint8: result.signed.bodyBytes instanceof Uint8Array,
          bodyBase64: toB64(result.signed.bodyBytes),
          chainId: result.signed.chainId,
          signature: result.signature,
        }
      },
      { signer: xplaKey.bech32Address },
    )
    const directRequest = await cosmosWallet.requests.next('keplr_signDirect')
    expect(directRequest.data.signOptions).toEqual({ preferNoSetFee: true })
    await directRequest.approve()
    const directResult = await directPromise
    expect(directResult.accountNumberIsBigInt).toBe(true)
    expect(directResult.authInfoIsUint8).toBe(true)
    expect(directResult.bodyIsUint8).toBe(true)
    expect(
      Cosmos.Signing.verifyDirectSignature(
        {
          accountNumber: directResult.accountNumberString,
          authInfoBytes: directResult.authInfoBase64,
          bodyBytes: directResult.bodyBase64,
          chainId: directResult.chainId,
        },
        directResult.signature,
        'ethsecp256k1',
      ),
    ).toBe(true)

    const aminoPromise = page.evaluate(async () => {
      const win = window as typeof window & {
        getOfflineSignerOnlyAmino(chainId: string): {
          getAccounts(): Promise<
            readonly { address: string; algo: string; pubkey: Uint8Array }[]
          >
          signAmino(
            signer: string,
            signDoc: unknown,
          ): Promise<Cosmos.Signing.AminoSignResponse>
          signDirect?: unknown
        }
      }
      const signer = win.getOfflineSignerOnlyAmino('osmosis-1')
      const accounts = await signer.getAccounts()
      const first = accounts[0]
      if (!first) throw new Error('Expected account')
      const response = await signer.signAmino(first.address, {
        account_number: '5',
        chain_id: 'osmosis-1',
        fee: { amount: [{ amount: '500', denom: 'uosmo' }], gas: '100000' },
        memo: 'amino browser test',
        msgs: [{ type: 'cosmos-sdk/MsgSend', value: { amount: '1' } }],
        sequence: '2',
      })
      return {
        hasSignDirect: 'signDirect' in signer,
        pubkeyIsUint8: first.pubkey instanceof Uint8Array,
        response,
      }
    })
    await (await cosmosWallet.requests.next('keplr_signAmino')).approve()
    const aminoResult = await aminoPromise
    expect(aminoResult.hasSignDirect).toBe(false)
    expect(aminoResult.pubkeyIsUint8).toBe(true)
    expect(
      Cosmos.Signing.verifyAminoSignature(
        aminoResult.response.signed,
        aminoResult.response.signature,
        'secp256k1',
      ),
    ).toBe(true)

    // Register keystorechange listener, then toggle Ledger & accounts from Node controls.
    await page.evaluate(() => {
      const count = { value: 0 }
      window.addEventListener('keplr_keystorechange', () => {
        count.value++
      })
      Object.assign(window, { __keplrKeystoreChanges: count })
    })

    await connection.setLedger(true)
    const autoAfterLedger = await page.evaluate(async () => {
      const win = window as typeof window & {
        __keplrKeystoreChanges: { value: number }
        getOfflineSignerAuto(chainId: string): Promise<Record<string, unknown>>
      }
      const autoSigner = await win.getOfflineSignerAuto('osmosis-1')
      return {
        changes: win.__keplrKeystoreChanges.value,
        hasSignDirect: 'signDirect' in autoSigner,
      }
    })
    expect(autoAfterLedger).toEqual({ changes: 1, hasSignDirect: false })

    await connection.setAccounts([Cosmos.Identity.bob])
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const win = window as typeof window & {
            __keplrKeystoreChanges: { value: number }
            keplr: { getKey(chainId: string): Promise<{ name: string }> }
          }
          const key = await win.keplr.getKey('osmosis-1')
          return { changes: win.__keplrKeystoreChanges.value, name: key.name }
        }),
      )
      .toEqual({ changes: 2, name: 'Bob' })

    // Reload keeps origin authorization active.
    await page.reload()
    const afterReload = await page.evaluate(async () => {
      const win = window as typeof window & {
        keplr: {
          getKey(chainId: string): Promise<{ isNanoLedger: boolean; name: string }>
        }
      }
      return win.keplr.getKey('dimension_37-1')
    })
    expect(afterReload).toMatchObject({
      algo: 'ethsecp256k1',
      bech32Address: Cosmos.Identity.address(Cosmos.Identity.bob, {
        algo: 'ethsecp256k1',
        bech32Prefix: 'xpla',
        coinType: 60,
      }),
      isNanoLedger: true,
      name: 'Bob',
    })
  } finally {
    await context.close()
    await browser.close()
  }
}, 30_000)

test('isolates Keplr and Cosmostation browser surfaces and rejects duplicate Cosmos targets before mutating context', async () => {
  const keplrWallet = Cosmos.Wallet.keplr({
    accounts: [Cosmos.Identity.alice, Cosmos.Identity.bob],
    chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
    id: 'cosmos-keplr',
    name: 'Keplr',
    providerTarget: 'keplr',
  })
  const cosmostationWallet = Cosmos.Wallet.keplr({
    accounts: [Cosmos.Identity.alice, Cosmos.Identity.bob],
    chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
    id: 'cosmos-cosmostation',
    name: 'Cosmostation',
    providerTarget: 'cosmostation',
  })
  const environment = Environment.create({
    wallets: [keplrWallet, cosmostationWallet],
  })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  await context.route('https://app.example/**', (route) =>
    route.fulfill({
      body: '<!doctype html><title>Fixture</title>',
      contentType: 'text/html',
    }),
  )
  await Browser.attach({ context, environment })
  const page = await context.newPage()

  try {
    await page.goto('https://app.example/')
    const enableKeplr = page.evaluate(async () => {
      const win = window as typeof window & {
        keplr: { enable(chainIds: string[]): Promise<void> }
      }
      await win.keplr.enable(['osmosis-1'])
    })
    await (
      await environment.wallet('cosmos-keplr').requests.next('keplr_enable')
    ).approve()
    await enableKeplr

    const enableCosmo = page.evaluate(async () => {
      const win = window as typeof window & {
        cosmostation: {
          providers: { keplr: { enable(chainIds: string[]): Promise<void> } }
        }
      }
      await win.cosmostation.providers.keplr.enable(['osmosis-1'])
    })
    const cosmoConnection = await (
      await environment.wallet('cosmos-cosmostation').requests.next('keplr_enable')
    ).approve()
    await enableCosmo

    await page.evaluate(() => {
      const events = { cosmostation: 0, keplr: 0 }
      window.addEventListener('keplr_keystorechange', () => {
        events.keplr++
      })
      window.addEventListener('cosmostation_keystorechange', () => {
        events.cosmostation++
      })
      Object.assign(window, { __surfaceEvents: events })
    })

    await cosmoConnection.setAccounts([Cosmos.Identity.bob])

    await expect
      .poll(() =>
        page.evaluate(async () => {
          const win = window as typeof window & {
            __surfaceEvents: { cosmostation: number; keplr: number }
            cosmostation: {
              providers: { keplr: { getKey(chainId: string): Promise<{ name: string }> } }
            }
            keplr: { getKey(chainId: string): Promise<{ name: string }> }
          }
          return {
            cosmoName: (await win.cosmostation.providers.keplr.getKey('osmosis-1')).name,
            events: win.__surfaceEvents,
            keplrName: (await win.keplr.getKey('osmosis-1')).name,
          }
        }),
      )
      .toEqual({
        cosmoName: 'Bob',
        events: { cosmostation: 1, keplr: 0 },
        keplrName: 'Alice',
      })
  } finally {
    await context.close()
    await browser.close()
  }

  const duplicateEnv = Environment.create({
    wallets: [
      Cosmos.Wallet.keplr({
        accounts: [Cosmos.Identity.alice],
        chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
        id: 'keplr-1',
        name: 'Keplr 1',
      }),
      Cosmos.Wallet.keplr({
        accounts: [Cosmos.Identity.bob],
        chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
        id: 'keplr-2',
        name: 'Keplr 2',
      }),
    ],
  })
  const validEnv = Environment.create({
    wallets: [
      Cosmos.Wallet.keplr({
        accounts: [Cosmos.Identity.alice],
        chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
        id: 'keplr-valid',
        name: 'Keplr Valid',
      }),
    ],
  })
  const duplicateBrowser = await chromium.launch({ headless: true })
  const duplicateContext = await duplicateBrowser.newContext()
  try {
    await expect(
      Browser.attach({ context: duplicateContext, environment: duplicateEnv }),
    ).rejects.toBeInstanceOf(InvalidRequestError)

    await expect(
      Browser.attach({ context: duplicateContext, environment: validEnv }),
    ).resolves.toMatchObject({
      environment: validEnv,
    })
  } finally {
    await duplicateContext.close()
    await duplicateBrowser.close()
    await duplicateEnv.dispose()
    await validEnv.dispose()
  }
}, 30_000)
