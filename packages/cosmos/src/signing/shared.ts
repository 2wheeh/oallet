import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { base64 } from '@scure/base'

import { SigningError } from '../errors/errors.js'
import type * as Identity from '../identity/identity.js'

export type PubKey = {
  readonly type: Identity.PubKeyType
  readonly value: string
}

export type StdSignature = {
  readonly pub_key: PubKey
  readonly signature: string
}

export type SignOptions = {
  readonly disableBalanceCheck?: boolean
  readonly preferNoSetFee?: boolean
  readonly preferNoSetMemo?: boolean
}

/** Hashes canonical sign bytes with SHA-256 (`secp256k1`) or Keccak-256 (`ethsecp256k1`). */
export function hashSignBytes(bytes: Uint8Array, algo: Identity.Algorithm): Uint8Array {
  return algo === 'ethsecp256k1' ? keccak_256(bytes) : sha256(bytes)
}

/** Decodes strict base64 payloads, throwing `SigningError` on malformed input. */
export function decodeBase64(encoded: string, label: string): Uint8Array {
  if (typeof encoded !== 'string') {
    throw new SigningError(`${label} must be a base64 string`)
  }
  if (encoded !== encoded.trim() || /\s/.test(encoded)) {
    throw new SigningError(`${label} is not valid base64`)
  }
  try {
    return base64.decode(encoded)
  } catch (cause) {
    throw new SigningError(`${label} is not valid base64`, { cause })
  }
}

/** Signs canonical pre-hash bytes using the derived account's configured curve hash. */
export function signCanonicalBytes(
  account: Identity.DerivedAccount,
  bytes: Uint8Array,
): StdSignature {
  const digest = hashSignBytes(bytes, account.algo)
  const signatureBytes = secp256k1
    .sign(digest, account.privateKey, { lowS: true })
    .toCompactRawBytes()
  return {
    pub_key: {
      type: account.pubKeyType,
      value: account.pubKeyBase64,
    },
    signature: base64.encode(signatureBytes),
  }
}

/** Verifies a 64-byte compact secp256k1 signature against canonical pre-hash bytes. */
export function verifyCanonicalBytes(
  bytes: Uint8Array,
  signature: StdSignature,
  algo: Identity.Algorithm,
): boolean {
  const expectedPubKeyType: Identity.PubKeyType =
    algo === 'ethsecp256k1' ? 'os/PubKeyEthSecp256k1' : 'tendermint/PubKeySecp256k1'
  if (
    !signature ||
    typeof signature !== 'object' ||
    !signature.pub_key ||
    typeof signature.pub_key !== 'object' ||
    signature.pub_key.type !== expectedPubKeyType
  ) {
    return false
  }
  try {
    const signatureBytes = decodeBase64(signature.signature, 'signature')
    const pubKeyBytes = decodeBase64(signature.pub_key.value, 'pub_key.value')
    if (signatureBytes.length !== 64 || pubKeyBytes.length !== 33) return false
    const digest = hashSignBytes(bytes, algo)
    return secp256k1.verify(signatureBytes, digest, pubKeyBytes, { lowS: true })
  } catch {
    return false
  }
}
