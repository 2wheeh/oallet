import { Errors } from '@oallet/core'

export class InvalidProfileError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_PROFILE_INVALID'
  override name = 'Cosmos.InvalidProfileError'
}

export class DuplicateChainError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_CHAIN_DUPLICATE'
  override name = 'Cosmos.DuplicateChainError'
}

export class ChainNotRegisteredError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_CHAIN_NOT_REGISTERED'
  override name = 'Cosmos.ChainNotRegisteredError'
  readonly providerCode = 4902
}

export class UnauthorizedError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_UNAUTHORIZED'
  override name = 'Cosmos.UnauthorizedError'
  readonly providerCode = 4100
}

export class InvalidParamsError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_INVALID_PARAMS'
  override name = 'Cosmos.InvalidParamsError'
  readonly providerCode = -32602
}

export class UnsupportedMethodError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_UNSUPPORTED_METHOD'
  override name = 'Cosmos.UnsupportedMethodError'
  readonly providerCode = 4200
}

export class LedgerDirectUnsupportedError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_LEDGER_DIRECT_UNSUPPORTED'
  override name = 'Cosmos.LedgerDirectUnsupportedError'
  readonly providerCode = 4200
}

export class SignerMismatchError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_SIGNER_MISMATCH'
  override name = 'Cosmos.SignerMismatchError'
  readonly providerCode = -32602
}

export class ConnectionNotFoundError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_CONNECTION_NOT_FOUND'
  override name = 'Cosmos.ConnectionNotFoundError'
}

export class StaleConnectionError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_CONNECTION_STALE'
  override name = 'Cosmos.StaleConnectionError'
}

export class ConnectionDisposedError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_CONNECTION_DISPOSED'
  override name = 'Cosmos.ConnectionDisposedError'
}

export class WalletDisconnectedError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_WALLET_DISCONNECTED'
  override name = 'Cosmos.WalletDisconnectedError'
  readonly providerCode = 4900
}

export class SigningError extends Errors.BaseError {
  override readonly code = 'OALLET_COSMOS_SIGNING_FAILED'
  override name = 'Cosmos.SigningError'
}
