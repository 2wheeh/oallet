import { SigningError } from '../errors/errors.js'
import type * as Identity from '../identity/identity.js'
import {
  decodeBase64,
  signCanonicalBytes,
  type StdSignature,
  verifyCanonicalBytes,
} from './shared.js'

export type DirectSignDoc = {
  readonly accountNumber: string
  readonly authInfoBytes: string
  readonly bodyBytes: string
  readonly chainId: string
}

export type DirectSignResponse = {
  readonly signature: StdSignature
  readonly signed: DirectSignDoc
}

const textEncoder = new TextEncoder()
const uint64Pattern = /^(0|[1-9][0-9]*)$/
const maxUint64 = 0xffff_ffff_ffff_ffffn

/** Encodes a `cosmos.tx.v1beta1.SignDoc` into deterministic proto3 wire bytes. */
export function encodeDirectSignDoc(signDoc: DirectSignDoc): Uint8Array {
  const bodyBytes = decodeBase64(signDoc.bodyBytes, 'signDoc.bodyBytes')
  const authInfoBytes = decodeBase64(signDoc.authInfoBytes, 'signDoc.authInfoBytes')
  if (typeof signDoc.chainId !== 'string') {
    throw new SigningError('signDoc.chainId must be a string')
  }
  const chainIdBytes = textEncoder.encode(signDoc.chainId)
  const accountNumber = parseUint64(signDoc.accountNumber)

  const parts: Uint8Array[] = []
  if (bodyBytes.length > 0) parts.push(encodeBytesField(0x0a, bodyBytes))
  if (authInfoBytes.length > 0) parts.push(encodeBytesField(0x12, authInfoBytes))
  if (chainIdBytes.length > 0) parts.push(encodeBytesField(0x1a, chainIdBytes))
  if (accountNumber > 0n) {
    parts.push(Uint8Array.of(0x20), encodeVarint(accountNumber))
  }
  return concatBytes(parts)
}

/** Produces a Keplr-compatible Direct signature response using real ECDSA signing. */
export function signDirect(
  account: Identity.DerivedAccount,
  signDoc: DirectSignDoc,
): DirectSignResponse {
  const normalized: DirectSignDoc = {
    accountNumber: signDoc.accountNumber,
    authInfoBytes: signDoc.authInfoBytes,
    bodyBytes: signDoc.bodyBytes,
    chainId: signDoc.chainId,
  }
  const signBytes = encodeDirectSignDoc(normalized)
  return {
    signature: signCanonicalBytes(account, signBytes),
    signed: normalized,
  }
}

/** Verifies a Direct signature against `signDoc` and `algo` (`secp256k1` or `ethsecp256k1`). */
export function verifyDirectSignature(
  signDoc: DirectSignDoc,
  signature: StdSignature,
  algo: Identity.Algorithm,
): boolean {
  try {
    return verifyCanonicalBytes(encodeDirectSignDoc(signDoc), signature, algo)
  } catch {
    return false
  }
}

function parseUint64(value: string): bigint {
  if (typeof value !== 'string' || !uint64Pattern.test(value)) {
    throw new SigningError('signDoc.accountNumber must be a non-negative uint64 string')
  }
  const parsed = BigInt(value)
  if (parsed > maxUint64) {
    throw new SigningError('signDoc.accountNumber exceeds uint64 range')
  }
  return parsed
}

function encodeBytesField(tag: number, payload: Uint8Array): Uint8Array {
  return concatBytes([Uint8Array.of(tag), encodeVarint(BigInt(payload.length)), payload])
}

function encodeVarint(value: bigint): Uint8Array {
  const bytes: number[] = []
  let current = value
  while (current >= 0x80n) {
    bytes.push(Number(current & 0x7fn) | 0x80)
    current >>= 7n
  }
  bytes.push(Number(current))
  return Uint8Array.from(bytes)
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let length = 0
  for (const chunk of chunks) length += chunk.length
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}
