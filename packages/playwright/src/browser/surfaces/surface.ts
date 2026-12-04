import type { Environment, Json, Profile } from '@oallet/core'

export type EnvironmentPort = {
  readonly [Environment.controller]: Environment.Controller
  readonly profiles: readonly Profile.Definition[]
  dispatch(input: Environment.DispatchInput): Promise<Json.Value>
}

export type SurfaceDescriptor<SurfaceProfile = unknown> = {
  readonly kind: string
  extract(environment: EnvironmentPort): readonly SurfaceProfile[]
  install(serializedProfiles: string): void
}
