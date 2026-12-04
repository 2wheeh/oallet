import { strictEqual } from 'node:assert'
import { createHash } from 'node:crypto'
import { Identity as CoreIdentity, Environment } from '@oallet/core'
import {
  Identity as CosmosIdentity,
  Profile as CosmosProfile,
  Signing as CosmosSigning,
  Wallet as CosmosWallet,
} from '@oallet/cosmos'
import { Identity, Profile, Transport, Wallet } from '@oallet/evm'
import { Fixture, Qr } from '@oallet/playwright'
import { Profile as SolanaProfile } from '@oallet/solana'
import { Client } from '@oallet/walletconnect'
import {
  Environment as BundledEnvironment,
  Identity as BundledIdentity,
} from 'oallet/core'
import {
  Identity as BundledCosmosIdentity,
  Profile as BundledCosmosProfile,
  Signing as BundledCosmosSigning,
  Wallet as BundledCosmosWallet,
} from 'oallet/cosmos'
import {
  Profile as BundledProfile,
  Transport as BundledTransport,
  Wallet as BundledWallet,
} from 'oallet/evm'
import { Fixture as BundledFixture } from 'oallet/playwright'
import { Profile as BundledSolanaProfile } from 'oallet/solana'
import { Client as BundledClient } from 'oallet/walletconnect'
import { PNG } from 'pngjs'
import encodeQR from 'qr'
import { anvil } from 'viem/chains'
import pkg from './node_modules/@oallet/core/package.json' with { type: 'json' }

if (BundledEnvironment !== Environment) throw new Error('core entrypoints diverged')
if (BundledIdentity !== CoreIdentity) throw new Error('identity entrypoints diverged')
if (BundledCosmosIdentity !== CosmosIdentity) {
  throw new Error('Cosmos identity entrypoints diverged')
}
if (BundledCosmosProfile !== CosmosProfile) {
  throw new Error('Cosmos profile entrypoints diverged')
}
if (BundledCosmosSigning !== CosmosSigning) {
  throw new Error('Cosmos signing entrypoints diverged')
}
if (BundledCosmosWallet !== CosmosWallet) {
  throw new Error('Cosmos wallet entrypoints diverged')
}
if (BundledProfile !== Profile) throw new Error('EVM entrypoints diverged')
if (BundledTransport !== Transport) throw new Error('EVM transport entrypoints diverged')
if (BundledWallet !== Wallet) throw new Error('EVM wallet entrypoints diverged')
if (BundledFixture !== Fixture) throw new Error('Playwright entrypoints diverged')
if (BundledSolanaProfile !== SolanaProfile) {
  throw new Error('Solana entrypoints diverged')
}
if (BundledClient !== Client) throw new Error('WalletConnect entrypoints diverged')

const wallet = Wallet.eoa({
  accounts: [Identity.alice],
  chains: [
    {
      chain: anvil,
      transport: Transport.unavailable(),
    },
  ],
  id: 'packed-wallet',
  name: 'Packed Wallet',
})
const cosmosWallet = CosmosWallet.keplr({
  accounts: [CosmosIdentity.alice],
  chains: [
    { bech32Prefix: 'osmo', chainId: 'osmosis-1' },
    {
      algo: 'ethsecp256k1',
      bech32Prefix: 'xpla',
      chainId: 'dimension_37-1',
      coinType: 60,
    },
  ],
  id: 'packed-cosmos-wallet',
  name: 'Packed Cosmos Wallet',
})
const environment = Environment.create({
  wallets: [wallet, cosmosWallet],
})
const chainId = await environment.dispatch({
  method: 'eth_chainId',
  origin: 'https://packed-consumer.example',
  walletId: wallet.profile.id,
})
if (chainId !== '0x7a69') throw new Error(`Unexpected chain: ${chainId}`)

await environment.wallet('packed-cosmos-wallet').autoApprove(async () => {
  await environment.dispatch({
    method: 'keplr_enable',
    origin: 'https://packed-consumer.example',
    params: [['osmosis-1', 'dimension_37-1']],
    walletId: cosmosWallet.profile.id,
  })
  const osmoKey = await environment.dispatch({
    method: 'keplr_getKey',
    origin: 'https://packed-consumer.example',
    params: ['osmosis-1'],
    walletId: cosmosWallet.profile.id,
  })
  const xplaKey = await environment.dispatch({
    method: 'keplr_getKey',
    origin: 'https://packed-consumer.example',
    params: ['dimension_37-1'],
    walletId: cosmosWallet.profile.id,
  })
  strictEqual(osmoKey.algo, 'secp256k1')
  strictEqual(xplaKey.algo, 'ethsecp256k1')
  strictEqual(xplaKey.ethereumHexAddress, Identity.alice.address)

  const signResponse = await environment.dispatch({
    method: 'keplr_signDirect',
    origin: 'https://packed-consumer.example',
    params: [
      'dimension_37-1',
      xplaKey.bech32Address,
      {
        accountNumber: '1',
        authInfoBytes: 'AQI=',
        bodyBytes: 'AwQ=',
        chainId: 'dimension_37-1',
      },
    ],
    walletId: cosmosWallet.profile.id,
  })
  strictEqual(
    CosmosSigning.verifyDirectSignature(
      signResponse.signed,
      signResponse.signature,
      'ethsecp256k1',
    ),
    true,
  )
})
const snapshot = await environment.snapshot()
if (snapshot.producedBy !== pkg.version) {
  throw new Error(`Unexpected snapshot producer: ${snapshot.producedBy}`)
}
await environment.dispose()

// Exercise qr 0.7 through the published package, not just workspace sources
// or browser-test transforms.
const hash = (label) => createHash('sha256').update(`${label}-13`).digest('hex')
const uri = `wc:${hash('topic')}@2?relay-protocol=irn&symKey=${hash('key')}&expiryTimestamp=2000000000`
const raw = encodeQR(uri, 'raw', { ecc: 'quartile', border: 2 })
const width = raw.length * 6
const image = new PNG({ width, height: width })
image.data.fill(255)
for (let y = 0; y < width; y++) {
  for (let x = 0; x < width; x++) {
    if (!raw[Math.floor(y / 6)][Math.floor(x / 6)]) continue
    const offset = (y * width + x) * 4
    image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 0
  }
}
strictEqual(
  await Qr.scan({ screenshot: async () => PNG.sync.write(image) }, { timeout: 0 }),
  uri,
)
