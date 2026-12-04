import type { Json } from '@oallet/core'

export type RegisterMessage = {
  readonly protocolVersion: 1
  readonly providerSessionId: string
  readonly type: 'register'
  readonly walletId: string
}

export type RequestMessage = {
  readonly method: string
  readonly params?: Json.Value | undefined
  readonly protocolVersion: 1
  readonly providerSessionId: string
  readonly requestId: string
  readonly type: 'request'
  readonly walletId: string
}

export type BridgeMessage = RegisterMessage | RequestMessage

export type RequestResponse = {
  readonly error?: {
    readonly code: number
    readonly data?: Json.Value | undefined
    readonly message: string
  }
  readonly protocolVersion: 1
  readonly requestId: string
  readonly result?: Json.Value | undefined
}

export type BrowserRegistration = {
  call(method: string, params?: Json.Value): Promise<Json.Value | undefined>
  readonly providerSessionId: string
  readonly ready: Promise<Json.Value | undefined>
}

export type BrowserRuntime = {
  randomUuid(): string
  register(options: {
    readonly onEvent?: (event: string, data?: unknown) => void
    readonly walletId: string
  }): BrowserRegistration
}

/** Installs the shared browser bridge runtime on top-level HTTP(S) pages. */
export function installBrowserRuntime() {
  if (globalThis.window !== globalThis.window.top) return
  if (!['http:', 'https:'].includes(globalThis.location.protocol)) return
  const randomUuid = () => {
    if (typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID()
    }
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = ((bytes.at(6) ?? 0) & 0x0f) | 0x40
    bytes[8] = ((bytes.at(8) ?? 0) & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  type Emit = (name: string, data?: unknown) => void
  const emitters = new Map<string, Emit>()
  const host = globalThis as typeof globalThis & {
    __oallet_bridge_v1__(message: BridgeMessage): Promise<unknown>
    __oallet_emit_v1__?: (
      providerSessionId: string,
      name: string,
      data?: unknown,
    ) => boolean
    __oallet_runtime_v1__?: BrowserRuntime
  }
  const bridge = (...args: [BridgeMessage]) => host.__oallet_bridge_v1__(...args)
  host.__oallet_emit_v1__ = (providerSessionId, name, data) => {
    const emit = emitters.get(providerSessionId)
    if (!emit) return false
    emit(name, data)
    return true
  }
  host.__oallet_runtime_v1__ = {
    randomUuid,
    register({ onEvent, walletId }) {
      const providerSessionId = randomUuid()
      emitters.set(providerSessionId, onEvent ?? (() => undefined))
      const ready = bridge({
        protocolVersion: 1,
        providerSessionId,
        type: 'register',
        walletId,
      }) as Promise<Json.Value | undefined>
      return {
        async call(method, params) {
          await ready
          const requestId = randomUuid()
          const response = (await bridge({
            method,
            ...(params === undefined ? {} : { params }),
            protocolVersion: 1,
            providerSessionId,
            requestId,
            type: 'request',
            walletId,
          })) as RequestResponse
          if (response.protocolVersion !== 1 || response.requestId !== requestId) {
            throw new Error('Oallet returned an invalid browser response')
          }
          if (response.error) {
            throw Object.assign(new Error(response.error.message), {
              code: response.error.code,
              ...(response.error.data === undefined ? {} : { data: response.error.data }),
            })
          }
          return response.result
        },
        providerSessionId,
        ready,
      }
    },
  }
}
