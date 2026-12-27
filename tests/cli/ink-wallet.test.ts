import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPurrCli } from '../../packages/cli/src/run.js'
import { mockFetch } from '../helpers.js'

describe('Ink hosted wallet', () => {
  const argv = process.argv
  const to = `0x${'1'.repeat(40)}`

  beforeEach(() => {
    vi.stubEnv('WALLET_API_URL', 'https://api.test')
    vi.stubEnv('WALLET_API_TOKEN', 'test-token')
    vi.stubEnv('INSTANCE_ID', 'inst-ink')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    process.argv = argv
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    { flags: ['--chain-type', 'ethereum', '--chain-id', '57073'] },
    { flags: ['--chain', 'ink'] },
    { flags: ['--chain-id=57073'] },
    {
      flags: [
        '--chain=InK',
        '--chain',
        'ink',
        '--chain-id',
        '057073',
        '--chain-id=57073',
        '--chain-type=ethereum',
      ],
    },
  ])('requests the hosted Ink EVM address for $flags', async ({ flags }) => {
    const request = mockFetch({ ok: true, data: { chainType: 'ethereum', chainId: 57073 } })
    vi.stubGlobal('fetch', request)
    process.argv = ['node', 'purr', 'wallet', 'address', ...flags]
    await runPurrCli()
    expect(request).toHaveBeenCalledOnce()
    const [url, init] = request.mock.calls[0]
    expect(new URL(url).pathname).toBe('/v1/instances/inst-ink/wallet/ensure')
    expect(JSON.parse(init.body)).toEqual({ chainType: 'ethereum', chainId: 57073 })
  })

  describe.each([
    { flags: ['--chain', 'ink'] },
    { flags: ['--chain-id', '57073'] },
    { flags: ['--chain-type', 'ethereum', '--chain-id', '57073'] },
  ])('balance $flags', ({ flags }) => {
    it.each([
      [undefined, null],
      ['ETH', null],
      ['WETH', '0x4200000000000000000000000000000000000006'],
      ['USDT0', '0x0200c29006150606b650577bbe7b6248f58470c1'],
      ['USDC', '0x2d270e6886d130d724215a266106e6832161eaed'],
      ['USDC.e', '0xf1815bd50389c46847f0bda824ec8da914045d14'],
    ] as const)('resolves %s on Ink', async (symbol, contract) => {
      const request = mockFetch({ ok: true, data: { chainType: 'ethereum', chainId: 57073 } })
      vi.stubGlobal('fetch', request)
      process.argv = [
        'node',
        'purr',
        'wallet',
        'balance',
        ...flags,
        ...(symbol ? ['--token', symbol] : []),
      ]
      await runPurrCli()
      expect(request).toHaveBeenCalledOnce()
      const [url, init] = request.mock.calls[0]
      expect(init.method).toBe('GET')
      const { pathname, searchParams } = new URL(url)
      expect(pathname).toBe('/v1/instances/inst-ink/wallet')
      expect(searchParams.get('chain_type')).toBe('ethereum')
      expect(searchParams.get('chain_id')).toBe('57073')
      expect(searchParams.get('token')).toBe(contract)
    })
  })

  it.each([
    { cmd: ['wallet', 'transfer', '--to', to], calls: 1 },
    { cmd: ['.pie', 'transfer', '--pie', 'offline.pie'], calls: 2 },
  ])('preserves matching Ink selectors for $cmd', async ({ cmd, calls }) => {
    const request = mockFetch({ ok: true, data: { walletAddress: to } })
    vi.stubGlobal('fetch', request)
    process.argv = [
      'node',
      'purr',
      ...cmd,
      '--amount',
      '1',
      '--token',
      'ETH',
      '--chain=InK',
      '--chain-id',
      '57073',
      '--chain-id=057073',
      '--chain-type=ethereum',
    ]
    await runPurrCli()
    expect(request).toHaveBeenCalledTimes(calls)
    const [url, init] = request.mock.calls[calls - 1]
    expect(new URL(url).pathname).toBe('/v1/instances/inst-ink/wallet/transfer')
    expect(JSON.parse(init.body)).toEqual({
      to,
      amount: '1',
      chainType: 'ethereum',
      chainId: 57073,
      assetType: 'native',
    })
  })

  describe.each([
    { cmd: ['wallet', 'address'] },
    { cmd: ['wallet', 'balance'] },
    {
      cmd: ['wallet', 'transfer', '--to', to, '--amount', '1', '--token', 'ETH'],
    },
    { cmd: ['.pie', 'transfer', '--pie', 'offline.pie', '--amount', '1'] },
    { cmd: ['.pie', 'transfer', '--channel', 'telegram', '--account', 'offline', '--amount', '1'] },
  ])('$cmd', ({ cmd }) => {
    it.each([
      '--chain arbitrum --chain-id 57073',
      '--chain ink --chain-id=42161',
      '--chain=ink\t --chain-id=42161',
      '--chain ink --chain-type solana',
      '--chain-type=sui --chain-id 57073',
      '--chain sui --chain-id 57073',
      '--chain-id 57073 --chain unknown',
      '--chain-id=57073 --chain-id 42161',
      '--chain-id 42161 --chain-id=57073',
      '--chain ink --chain=arbitrum',
      '--chain=arbitrum --chain ink',
      '--chain-type=sui --chain-type ethereum --chain ink',
      '--chain ink --chain-type ethereum --chain-type=solana',
      '--chain-id=57073x --chain-id=57073',
      '--chain-id=57073.1',
      '--chain-id=57073x',
      '--chain-id=57073e0',
      '--chain-id=-57073',
      '--chain-id=+57073',
      '--chain-id=0xdef1',
      '--chain-id=0',
      '--chain-id=9007199254740992',
      '--chain ink --chain-id=',
      '--chain-id=57073 --chain-type=',
    ])('rejects %s before any lookup or transfer', async (flags) => {
      const request = vi.fn()
      vi.stubGlobal('fetch', request)
      process.argv = ['node', 'purr', ...cmd, ...flags.split(' ')]
      await expect(runPurrCli()).rejects.toThrow(/chain/i)
      expect(request).not.toHaveBeenCalled()
    })
  })
})
