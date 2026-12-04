import { Identity as CoreIdentity, Environment } from '@oallet/core'
import {
  Errors as CosmosErrors,
  Identity as CosmosIdentity,
  Signing as CosmosSigning,
  Wallet as CosmosWallet,
} from '@oallet/cosmos'
import { Identity, Transport, Wallet } from '@oallet/evm'
import { Fixture } from '@oallet/playwright'
import {
  Identity as SolanaIdentity,
  Profile as SolanaProfile,
  Wallet as SolanaWallet,
} from '@oallet/solana'
import { Client } from '@oallet/walletconnect'
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import * as CoreEntry from 'oallet/core'
import * as CosmosEntry from 'oallet/cosmos'
import * as EvmEntry from 'oallet/evm'
import * as PlaywrightEntry from 'oallet/playwright'
import * as SolanaEntry from 'oallet/solana'
import * as WalletConnectEntry from 'oallet/walletconnect'
import { anvil } from 'viem/chains'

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
  chains: [{ bech32Prefix: 'osmo', chainId: 'osmosis-1' }],
  id: 'packed-cosmos-wallet',
  name: 'Packed Cosmos Wallet',
})
const environment = Environment.create({
  wallets: [wallet, cosmosWallet],
})
const chainError = new CosmosErrors.ChainNotRegisteredError(
  'There is no chain info for custom-1',
)
const cosmosChains = environment.wallet('packed-cosmos-wallet').chains.list()
const signRequestHandle = environment
  .wallet('packed-cosmos-wallet')
  .requests.next('keplr_signDirect')
const solanaProfile = SolanaProfile.keypair({
  accounts: [SolanaIdentity.alice],
  chains: ['solana:localnet'],
  id: 'packed-solana-wallet',
  name: 'Packed Solana Wallet',
})
const solanaEnvironment = Environment.create({
  wallets: [
    SolanaWallet.create({
      profile: solanaProfile,
      chains: [
        {
          chain: 'solana:localnet',
          rpc: createSolanaRpc('http://127.0.0.1:8899'),
          rpcSubscriptions: createSolanaRpcSubscriptions('ws://127.0.0.1:8900'),
        },
      ],
    }),
  ],
})
const walletConnectResource = {
  dispose: async () => undefined,
} satisfies Fixture.extend.WalletConnectResource
const pairingTimeout = new WalletConnectEntry.Errors.PairingTimeoutError(
  'Pairing timed out',
  { stage: 'pairing' },
)

const publicSurface = {
  chainError,
  clientCreate: Client.create,
  coreEnvironment: CoreEntry.Environment,
  coreIdentity: CoreEntry.Identity,
  cosmosChains,
  cosmosProfile: CosmosEntry.Profile,
  cosmosSigning: CosmosSigning.verifyDirectSignature,
  cosmosWallet: CosmosEntry.Wallet,
  environment,
  evmProfile: EvmEntry.Profile,
  evmTransport: EvmEntry.Transport,
  evmWallet: EvmEntry.Wallet,
  fixtureExtend: Fixture.extend,
  mnemonic: CoreIdentity.mnemonic,
  pairingTimeout,
  playwrightFixture: PlaywrightEntry.Fixture,
  signRequestHandle,
  solanaEnvironment,
  solanaProfile: SolanaEntry.Profile,
  walletConnectClient: WalletConnectEntry.Client,
  walletConnectResource,
}

void publicSurface
await environment.dispose()
await solanaEnvironment.dispose()
