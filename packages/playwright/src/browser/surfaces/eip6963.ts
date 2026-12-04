import type { Json } from '@oallet/core'

import type { BrowserRuntime } from '../runtime.js'
import type { SurfaceDescriptor } from './surface.js'

export type Eip6963Profile = {
  readonly icon?: string | undefined
  readonly id: string
  readonly name: string
  readonly rdns?: string | undefined
}

/** Browser injection surface for `eip155:eoa` profiles via EIP-6963 discovery. */
export const eip6963Surface: SurfaceDescriptor<Eip6963Profile> = {
  kind: 'eip155:eoa',
  extract(environment) {
    return environment.profiles
      .filter((profile) => profile.kind === 'eip155:eoa')
      .map(({ icon, id, name, rdns }) => ({
        ...(icon === undefined ? {} : { icon }),
        id,
        name,
        ...(rdns === undefined ? {} : { rdns }),
      }))
  },
  install: function install(serializedProfiles: string) {
    const runtime = (
      globalThis as typeof globalThis & { __oallet_runtime_v1__?: BrowserRuntime }
    ).__oallet_runtime_v1__
    if (!runtime) return
    const profiles = JSON.parse(serializedProfiles) as readonly Eip6963Profile[]
    const fallbackIcon =
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="black"/><circle cx="16" cy="16" r="6" fill="white"/></svg>'

    for (const profile of profiles) {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
      let connected = true
      const emit = (event: string, data?: unknown) => {
        if (event === 'connect') connected = true
        if (event === 'disconnect') connected = false
        for (const listener of listeners.get(event) ?? []) listener(data)
      }
      const registration = runtime.register({ onEvent: emit, walletId: profile.id })
      const provider = {
        isConnected: () => connected,
        on(event: string, listener: (...args: unknown[]) => void) {
          const set = listeners.get(event) ?? new Set()
          set.add(listener)
          listeners.set(event, set)
          return provider
        },
        removeListener(event: string, listener: (...args: unknown[]) => void) {
          listeners.get(event)?.delete(listener)
          return provider
        },
        async request(request: { method: string; params?: unknown }) {
          if (!request || typeof request.method !== 'string') {
            throw new Error('EIP-1193 request requires a method')
          }
          return registration.call(
            request.method,
            request.params === undefined ? undefined : (request.params as Json.Value),
          )
        },
      }
      const detail = Object.freeze({
        info: Object.freeze({
          icon: profile.icon ?? fallbackIcon,
          name: profile.name,
          rdns:
            profile.rdns ??
            `dev.oallet.${profile.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`,
          uuid: registration.providerSessionId,
        }),
        provider,
      })
      const announce = () =>
        globalThis.window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail,
          }),
        )
      globalThis.window.addEventListener('eip6963:requestProvider', announce)
      void registration.ready.then((state) => {
        if (state && typeof state === 'object' && 'connected' in state) {
          connected = state.connected === true
        }
        queueMicrotask(announce)
      })
    }
  },
}
