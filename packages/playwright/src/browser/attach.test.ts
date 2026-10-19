import { Environment, Profile, type Wallet } from '@oallet/core'
import { chromium, type Page } from '@playwright/test'
import type { EIP6963ProviderDetail } from 'mipd'
import { expect, test, vi } from 'vite-plus/test'

import { DeliveryError } from '../errors/errors.js'
import * as Browser from './exports.js'
import { bindingName } from './protocol.js'

test.each([false, true])(
  'announces the restored connection state (%s) only after registration',
  async (restoredConnected) => {
    let connected = restoredConnected
    const adapter: Wallet.Adapter = {
      profile: Profile.define({
        data: {},
        id: 'wallet',
        kind: 'eip155:eoa',
        name: 'Oallet Test Wallet',
      }),
      prepare: () => ({ type: 'return', value: '0x1' }),
      reset() {
        connected = !restoredConnected
      },
      restore(snapshot) {
        connected = snapshot === true
      },
      snapshot: () => connected,
      state: () => ({ chainId: '0x1', connected }),
      validateSnapshot() {},
    }
    const environment = Environment.create({ wallets: [adapter] })
    const snapshot = await environment.snapshot()
    await environment.reset()
    await environment.restore(snapshot)
    const browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    let releaseRegistration = () => {}
    const registration = new Promise<void>((resolve) => {
      releaseRegistration = resolve
    })
    const exposeBinding = context.exposeBinding.bind(context)
    vi.spyOn(context, 'exposeBinding').mockImplementation((name, callback) =>
      exposeBinding(name, async (source, ...args) => {
        if (name === bindingName && args[0]?.type === 'register') await registration
        return callback(source, ...args)
      }),
    )
    await context.route('https://app.example/**', (route) =>
      route.fulfill({
        body: `<!doctype html><script>
          window.states = [];
          window.connections = [];
          window.firstChainId = new Promise((resolve) => {
            window.addEventListener('eip6963:announceProvider', ({ detail }) => {
              window.states.push(detail.provider.isConnected());
              if (window.states.length === 1) {
                Promise.resolve().then(() => {
                  detail.provider.on('connect', (info) => window.connections.push(info));
                });
              }
              resolve(detail.provider.request({ method: 'eth_chainId' }));
            });
          });
          window.dispatchEvent(new Event('eip6963:requestProvider'));
        </script>`,
        contentType: 'text/html',
      }),
    )

    try {
      await Browser.attach({ context, environment })
      const page = await context.newPage()
      await page.goto('https://app.example/')
      const states = () =>
        page.evaluate(() => (window as typeof window & { states: boolean[] }).states)
      expect(await states()).toEqual([])

      releaseRegistration()
      await expect.poll(states).toEqual([restoredConnected])
      await expect(
        page.evaluate(
          () =>
            (window as typeof window & { firstChainId: Promise<string> }).firstChainId,
        ),
      ).resolves.toBe('0x1')
      await page.evaluate(() =>
        window.dispatchEvent(new Event('eip6963:requestProvider')),
      )
      expect(await states()).toEqual([restoredConnected, restoredConnected])
      expect(
        await page.evaluate(
          () =>
            (window as typeof window & { connections: { chainId: string }[] })
              .connections,
        ),
      ).toEqual(restoredConnected ? [{ chainId: '0x1' }] : [])
    } finally {
      releaseRegistration()
      await context.close()
      await browser.close()
      await environment.dispose()
    }
  },
  30_000,
)

test.each(['https', 'http'])(
  'discovers providers from app startup with unique UUIDs on %s pages',
  async (protocol) => {
    const profiles = ['wallet-a', 'wallet-b'].map((id) =>
      Profile.define({
        data: {},
        id,
        kind: 'eip155:eoa',
        name: `Oallet "${id}" \n </script>`,
        rdns: `app.example.${id}`,
      }),
    )
    const wallets: Wallet.Adapter[] = profiles.map((profile) => ({
      profile,
      prepare: () => ({ type: 'return', value: '0x1' }),
      reset() {},
      restore() {},
      snapshot: () => null,
      validateSnapshot() {},
    }))
    const environment = Environment.create({ wallets })
    const browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    const pageErrors: Error[] = []
    context.on('page', (page) => {
      page.on('pageerror', (error) => pageErrors.push(error))
    })
    const url = `${protocol}://app.example/`
    await context.route(`${url}**`, (route) =>
      route.fulfill({
        body: `<!doctype html><script>
          window.providers = [];
          window.initialProviders = new Promise((resolve) => {
            window.addEventListener('eip6963:announceProvider', (event) => {
              window.providers.push(event.detail);
              if (window.providers.length === 2) resolve([...window.providers]);
            });
          });
          window.dispatchEvent(new Event('eip6963:requestProvider'));
          window.chainIds = window.initialProviders.then((providers) =>
            Promise.all(providers.map(({ provider }) =>
              provider.request({ method: 'eth_chainId' })
            ))
          );
        </script>`,
        contentType: 'text/html',
      }),
    )
    await Browser.attach({ context, environment })

    try {
      const page = await context.newPage()
      await page.goto(url)
      const initial = await readDiscovery(page)
      expect(initial.secure).toBe(protocol === 'https')
      expect(initial.nativeUuid).toBe(protocol === 'https' ? 'function' : 'undefined')
      expect(initial.names).toEqual(profiles.map(({ name }) => name))
      expect(initial.rdns).toEqual(profiles.map(({ rdns }) => rdns))
      expect(initial.chainIds).toEqual(['0x1', '0x1'])
      expect(initial.sameProviders).toBe(true)
      expect(initial.frozen).toBe(true)
      expect(initial.runtimeGlobal).toBe(false)
      expect(initial.legacyProvider).toBe(false)

      const secondPage = await context.newPage()
      await secondPage.goto(url)
      const second = await readDiscovery(secondPage)
      await page.reload()
      const reloaded = await readDiscovery(page)
      const uuids = [...initial.uuids, ...second.uuids, ...reloaded.uuids]
      expect(uuids).toHaveLength(6)
      expect(new Set(uuids).size).toBe(6)
      for (const uuid of uuids) {
        expect(uuid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        )
      }
      const requests = environment.trace.events.filter(
        (event) => event.type === 'request.received',
      )
      expect(requests).toHaveLength(6)
      expect(new Set(requests.map(({ requestId }) => requestId)).size).toBe(6)
      expect(pageErrors).toEqual([])
    } finally {
      await context.close()
      await browser.close()
      await environment.dispose()
    }
  },
  30_000,
)

async function readDiscovery(page: Page) {
  return page.evaluate(async () => {
    const globals = window as typeof window & {
      chainIds: Promise<string[]>
      initialProviders: Promise<EIP6963ProviderDetail[]>
      providers: EIP6963ProviderDetail[]
    }
    const initial = await globals.initialProviders
    const count = globals.providers.length
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    const repeated = globals.providers.slice(count)
    return {
      chainIds: await globals.chainIds,
      frozen: initial.every(
        (detail) => Object.isFrozen(detail) && Object.isFrozen(detail.info),
      ),
      legacyProvider: 'ethereum' in window,
      names: initial.map(({ info }) => info.name),
      nativeUuid: typeof crypto.randomUUID,
      rdns: initial.map(({ info }) => info.rdns),
      runtimeGlobal: 'oalletRuntime' in window,
      sameProviders:
        repeated.length === initial.length &&
        repeated.every((detail, index) => detail === initial[index]),
      secure: isSecureContext,
      uuids: initial.map(({ info }) => info.uuid),
    }
  })
}

test('announces an EIP-6963 provider and bridges requests to the controller', async () => {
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

    for (const code of [4001, -32042]) {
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
          const rejection = error as Error & { code?: number; data?: unknown }
          return {
            code: rejection.code,
            data: rejection.data,
            message: rejection.message,
          }
        }
      })
      const signRequest = await environment
        .wallet('wallet')
        .requests.next('personal_sign')
      signRequest.reject({
        code,
        data: { reason: 'Signing was declined' },
        message: 'User rejected signing',
      })

      await expect(rejected).resolves.toEqual({
        code,
        data: { reason: 'Signing was declined' },
        message: 'User rejected signing',
      })
    }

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
          on(event: string, listener: (value: unknown) => void): unknown
          removeListener(event: string, listener: (value: unknown) => void): unknown
          request(input: { method: string }): Promise<unknown>
        }
      }>((resolve) => {
        window.addEventListener('eip6963:announceProvider', ((event: CustomEvent) => {
          resolve(event.detail)
        }) as EventListener)
        window.dispatchEvent(new Event('eip6963:requestProvider'))
      })
      const events: unknown[] = []
      const listener = (accounts: unknown) => events.push(accounts)
      const removedListener = () => events.push('removed listener was called')
      if (detail.provider.on('accountsChanged', listener) !== detail.provider) {
        throw new Error('Provider.on must return the provider')
      }
      detail.provider.on('accountsChanged', listener)
      detail.provider.on('accountsChanged', removedListener)
      if (
        detail.provider.removeListener('accountsChanged', removedListener) !==
        detail.provider
      ) {
        throw new Error('Provider.removeListener must return the provider')
      }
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
      .toEqual([
        ['0x0000000000000000000000000000000000000002'],
        ['0x0000000000000000000000000000000000000002'],
      ])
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
