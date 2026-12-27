import { apiGet, resolveCredentials } from '@pieverseio/purr-core/api-client'
import { isNative } from '@pieverseio/purr-core/shared'
import {
  SOLANA_CHAIN_ID,
  walletChainArgs,
  chainNameToId,
  inferChainId,
  resolveToken,
} from '@pieverseio/purr-core/token-registry'
import { SUI_NETWORK, isSuiSelection, resolveSuiCoin, withoutRedundantSuiFields } from './sui.js'

interface WalletBalanceResponse {
  ok: boolean
  data: {
    address: string
    chainId: number
    chainType: string
    balance: string
    balanceFormatted: string
    currency?: string
    symbol?: string
    decimals?: number
    tokenAddress?: string
  } | null
  error?: string
}

export async function walletBalance(input: Record<string, string>): Promise<void> {
  const args = walletChainArgs(input)
  const { instanceId } = resolveCredentials()

  const params = new URLSearchParams()
  params.set('balance', 'true')

  if (isSuiSelection(args)) {
    // Sui is identified by its network, not a chain id.
    params.set('chain_type', 'sui')
    params.set('caip2', SUI_NETWORK)
    const coin = resolveSuiCoin(args.token)
    if (coin.assetType === 'sui_coin') params.set('token', coin.tokenAddress)
    return printWalletBalance(instanceId, params)
  }

  const chainNameId = args.chain ? chainNameToId(args.chain) : undefined
  if (args.chain && chainNameId === undefined) {
    throw new Error(`Unknown --chain: ${args.chain}`)
  }
  const inferredChainId = args['chain-type'] === 'solana' ? SOLANA_CHAIN_ID : inferChainId(args)
  const chainType =
    args['chain-type'] ?? (inferredChainId === SOLANA_CHAIN_ID ? 'solana' : 'ethereum')

  if (args.token) {
    const tokenChainId = chainType === 'solana' ? SOLANA_CHAIN_ID : inferredChainId
    const tokenAddress = resolveToken(args.token, tokenChainId)
    if (chainType === 'solana' || !isNative(tokenAddress)) {
      params.set('token', tokenAddress)
    }
    params.set('chain_type', chainType)
  } else if (args['chain-type'] || args.chain) {
    params.set('chain_type', chainType)
  }

  if (args['chain-id']) {
    params.set('chain_id', args['chain-id'])
  } else if (chainType === 'ethereum' && chainNameId !== undefined) {
    params.set('chain_id', String(chainNameId))
  }

  await printWalletBalance(instanceId, params)
}

async function printWalletBalance(instanceId: string, params: URLSearchParams): Promise<void> {
  const res = await apiGet<WalletBalanceResponse>(
    `/v1/instances/${instanceId}/wallet?${params.toString()}`,
  )

  if (!res.ok) {
    throw new Error(res.error ?? 'Failed to get wallet balance')
  }

  if (!res.data) {
    throw new Error('No wallet found. Use `purr wallet address` first to create one.')
  }

  console.log(
    JSON.stringify(res.data.chainType === 'sui' ? withoutRedundantSuiFields(res.data) : res.data),
  )
}
