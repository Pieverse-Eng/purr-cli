import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPurrCli } from '../../packages/cli/src/run.js'
import { mockFetch } from '../helpers.js'

describe('Ink hosted wallet', () => {
  const argv = process.argv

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

  it('requests the hosted EVM address for numeric chain ID 57073', async () => {
    const request = mockFetch({ ok: true, data: { chainType: 'ethereum', chainId: 57073 } })
    vi.stubGlobal('fetch', request)
    process.argv = [
      'node',
      'purr',
      'wallet',
      'address',
      '--chain-type',
      'ethereum',
      '--chain-id',
      '57073',
    ]
    await runPurrCli()
    expect(request).toHaveBeenCalledOnce()
    const [url, init] = request.mock.calls[0]
    expect(new URL(url).pathname).toBe('/v1/instances/inst-ink/wallet/ensure')
    expect(JSON.parse(init.body)).toEqual({ chainType: 'ethereum', chainId: 57073 })
  })

  describe.each([
    { flags: ['--chain', 'ink'] },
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
})
