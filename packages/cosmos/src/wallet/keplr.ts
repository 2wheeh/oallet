import * as Profile from '../profile/keplr.js'
import { create, type Instance } from './create.js'

/** Creates a Keplr-compatible Cosmos wallet adapter directly from Keplr profile options. */
export function keplr<const Id extends string = string>(
  options: keplr.Options<Id>,
): Instance<Id> {
  return create({ profile: Profile.keplr(options) })
}

export declare namespace keplr {
  type Options<Id extends string = string> = Profile.keplr.Options<Id>
  type ReturnType<Id extends string = string> = Instance<Id>
}
