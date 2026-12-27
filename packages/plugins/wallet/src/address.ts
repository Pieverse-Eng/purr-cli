import { walletChainArgs } from '@pieverseio/purr-core/token-registry'
import { apiPost, resolveCredentials } from '@pieverseio/purr-core/api-client'
import { withoutRedundantSuiFields } from './sui.js'

export interface WalletAddressData {
  address: string
  chainId: number
  chainType: string
  createdNow: boolean
}

interface WalletAddressResponse {
  ok: boolean
  data: WalletAddressData
  error?: string
}

export async function getWalletAddress(input: Record<string, string>): Promise<WalletAddressData> {
  const args = walletChainArgs(input)
  const { instanceId } = resolveCredentials()
  const body: Record<string, unknown> = {}

  if (args['chain-type']) {
    body.chainType = args['chain-type']
  }
  if (args['chain-id']) {
    body.chainId = Number(args['chain-id'])
  }

  const res = await apiPost<WalletAddressResponse>(
    `/v1/instances/${instanceId}/wallet/ensure`,
    body,
  )

  if (!res.ok) {
    throw new Error(res.error ?? 'Failed to get wallet address')
  }

  return res.data
}

export async function walletAddress(args: Record<string, string>): Promise<void> {
  const data = await getWalletAddress(args)
  console.log(
    JSON.stringify(
      data.chainType === 'sui'
        ? withoutRedundantSuiFields({ ...data } as Record<string, unknown>)
        : data,
    ),
  )
}
