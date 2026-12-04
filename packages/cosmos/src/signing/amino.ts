import type { Json } from '@oallet/core'

import type * as Identity from '../identity/identity.js'
import { signCanonicalBytes, type StdSignature, verifyCanonicalBytes } from './shared.js'

export type Coin = {
  readonly amount: string
  readonly denom: string
}

export type StdFee = {
  readonly amount: readonly Coin[]
  readonly gas: string
  readonly granter?: string
  readonly payer?: string
}

export type AminoMsg = {
  readonly type: string
  readonly value: Json.Value
}

export type StdSignDoc = {
  readonly account_number: string
  readonly chain_id: string
  readonly fee: StdFee
  readonly memo: string
  readonly msgs: readonly AminoMsg[]
  readonly sequence: string
  readonly timeout_height?: string
}

export type AminoSignResponse = {
  readonly signature: StdSignature
  readonly signed: StdSignDoc
}

const textEncoder = new TextEncoder()

/** Serializes an Amino `StdSignDoc` into sorted, Go-compatible canonical UTF-8 JSON bytes. */
export function serializeAminoSignDoc(signDoc: StdSignDoc): Uint8Array {
  const sorted = JSON.stringify(sortValue(signDoc as Json.Value))
  const escaped = sorted
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
  return textEncoder.encode(escaped)
}

/** Produces a Keplr-compatible Amino signature response using real ECDSA signing. */
export function signAmino(
  account: Identity.DerivedAccount,
  signDoc: StdSignDoc,
): AminoSignResponse {
  const signBytes = serializeAminoSignDoc(signDoc)
  return {
    signature: signCanonicalBytes(account, signBytes),
    signed: signDoc,
  }
}

/** Verifies an Amino signature against `signDoc` and `algo` (`secp256k1` or `ethsecp256k1`). */
export function verifyAminoSignature(
  signDoc: StdSignDoc,
  signature: StdSignature,
  algo: Identity.Algorithm,
): boolean {
  try {
    return verifyCanonicalBytes(serializeAminoSignDoc(signDoc), signature, algo)
  } catch {
    return false
  }
}

function sortValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => sortValue(item))
  const record = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  // Match CosmJS sortedJsonStringify UTF-16 code unit ordering rather than localeCompare.
  for (const key of Object.keys(record).sort()) {
    const entry = record[key]
    if (entry !== undefined) result[key] = sortValue(entry)
  }
  return result
}
