import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lighterCommand } from '@pieverseio/purr-plugin-lighter/index'
import { mockFetch } from '../../helpers.js'

describe('lighter plugin', () => {
  beforeEach(() => {
    process.env.WALLET_API_URL = 'https://api.test'
    process.env.WALLET_API_TOKEN = 'test-token'
    process.env.INSTANCE_ID = 'inst-123'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.WALLET_API_URL
    delete process.env.WALLET_API_TOKEN
    delete process.env.INSTANCE_ID
  })

  it('submits a native bracket with one request and a shared expiry intent', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)
    await lighterCommand('bracket-order', {
      'market-id': '0',
      side: 'buy',
      size: '0.01',
      price: '3000',
      'stop-loss-trigger': '2900',
      'stop-loss-price': '2890',
      'take-profit-trigger': '3300',
      'take-profit-price': '3290',
      'expires-in': '7d',
    })
    expect(mock).toHaveBeenCalledOnce()
    expect(mock.mock.calls[0][0]).toContain('/lighter/bracket-order')
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({
      entry: { marketId: 0, side: 'buy', size: '0.01', price: '3000', expiresIn: '7d' },
      stopLoss: { triggerPrice: '2900', price: '2890' },
      takeProfit: { triggerPrice: '3300', price: '3290' },
    })
  })

  it.each(['buy', 'sell'])(
    'submits a market bracket for %s without an entry price',
    async (side) => {
      const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      vi.stubGlobal('fetch', mock)
      await lighterCommand('bracket-order', {
        'market-id': '0',
        type: 'market',
        side,
        size: '0.01',
        'slippage-bps': '50',
        'stop-loss-trigger': '2900',
        'stop-loss-price': '2890',
        'take-profit-trigger': '3300',
        'take-profit-price': '3290',
        'expires-in': '7d',
      })
      expect(mock).toHaveBeenCalledOnce()
      expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({
        entry: {
          marketId: 0,
          type: 'market',
          side,
          size: '0.01',
          slippageBps: 50,
          timeInForce: 'ioc',
          expiresIn: '7d',
        },
        stopLoss: { triggerPrice: '2900', price: '2890' },
        takeProfit: { triggerPrice: '3300', price: '3290' },
      })
    },
  )

  it.each([
    { 'slippage-bps': undefined },
    { 'slippage-bps': '-1' },
    { 'slippage-bps': '10000' },
    { 'slippage-bps': '0.5' },
    { price: '3000' },
    { 'time-in-force': 'gtt' },
    { 'expires-in': undefined },
    { 'reduce-only': 'true' },
    { 'trigger-price': '2900' },
  ])('rejects invalid market bracket flags without submitting: %j', async (override) => {
    const mock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', mock)
    await expect(
      lighterCommand('bracket-order', {
        'market-id': '0',
        type: 'market',
        side: 'buy',
        size: '0.01',
        'slippage-bps': '50',
        'stop-loss-trigger': '2900',
        'stop-loss-price': '2890',
        'take-profit-trigger': '3300',
        'take-profit-price': '3290',
        'expires-in': '7d',
        ...override,
      }),
    ).rejects.toThrow()
    expect(mock).not.toHaveBeenCalled()
  })

  it.each([
    { 'expires-in': undefined },
    { type: 'market', 'expires-in': '7d' },
    { 'slippage-bps': '50', 'expires-in': '7d' },
    { 'reduce-only': 'true', 'expires-in': '7d' },
  ])('rejects invalid bracket input locally: %j', async (extra) => {
    const mock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', mock)
    await expect(
      lighterCommand('bracket-order', {
        'market-id': '0',
        side: 'buy',
        size: '0.01',
        price: '3000',
        'stop-loss-trigger': '2900',
        'stop-loss-price': '2890',
        'take-profit-trigger': '3300',
        'take-profit-price': '3290',
        ...extra,
      } as Record<string, string>),
    ).rejects.toThrow()
    expect(mock).not.toHaveBeenCalled()
  })

  it('calls read endpoints with the 20s timeout and without Idempotency-Key', async () => {
    const mock = mockFetch({ ok: true, data: { networks: [] } })
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('deposit-networks', {})

    expect(mock).toHaveBeenCalledOnce()
    expect(mock.mock.calls[0][0]).toBe(
      'https://api.test/v1/instances/inst-123/lighter/deposit-networks',
    )
    expect(mock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      headers: {
        Authorization: 'Bearer test-token',
      },
    })
    expect(mock.mock.calls[0][1].headers['Idempotency-Key']).toBeUndefined()
    expect(mock.mock.calls[0][1].signal).toBeDefined()
    expect(timeoutSpy).toHaveBeenCalledWith(20_000)
  })

  it('calls side-effect write endpoints without client idempotency or timeout', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('order', {
      'market-id': '0',
      side: 'buy',
      size: '0.01',
      price: '3000',
    })

    expect(mock).toHaveBeenCalledOnce()
    expect(mock.mock.calls[0][0]).toBe('https://api.test/v1/instances/inst-123/lighter/order')
    expect(mock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
      },
    })
    expect(mock.mock.calls[0][1].headers['Idempotency-Key']).toBeUndefined()
    expect(mock.mock.calls[0][1].signal).toBeUndefined()
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({
      marketId: 0,
      side: 'buy',
      size: '0.01',
      price: '3000',
    })
  })

  it('covers the /orders write alias without client idempotency', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('place-orders', {
      'market-id': '0',
      side: 'buy',
      size: '0.01',
      price: '3000',
    })

    expect(mock).toHaveBeenCalledOnce()
    expect(mock.mock.calls[0][0]).toBe('https://api.test/v1/instances/inst-123/lighter/orders')
    expect(mock.mock.calls[0][1].headers['Idempotency-Key']).toBeUndefined()
  })

  it('passes large Lighter order indexes as strings', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)
    const orderIndex = '577305177111181113'

    await lighterCommand('cancel', {
      'market-id': '0',
      'order-index': orderIndex,
    })
    await lighterCommand('modify', {
      'market-id': '0',
      'order-index': orderIndex,
      size: '0.01',
      price: '3000',
    })

    expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({ orderIndex })
    expect(JSON.parse(mock.mock.calls[1][1].body)).toMatchObject({ orderIndex })
  })

  it('refuses a wider cancel or amendment when unsupported terms would be silently dropped', async () => {
    const target = { 'market-id': '0', 'order-index': '577305177111181113' }
    const modify = { ...target, size: '0.01', price: '3000' }
    await expect(lighterCommand('modify', { ...modify, 'reduce-only': 'true' })).rejects.toThrow(
      'Unsupported',
    )
    await expect(lighterCommand('modify', { ...modify, orderIndex: '2' })).rejects.toThrow(
      'duplicate',
    )
    await expect(lighterCommand('modify', { ...modify, 'market-type': 'spot' })).rejects.toThrow(
      '--market-type',
    )
    await expect(lighterCommand('cancel-all', target)).rejects.toThrow('Unsupported')
    await expect(lighterCommand('modify', { ...modify, 'body-json': '{}' })).rejects.toThrow(
      'combine',
    )
    await expect(
      lighterCommand('order', {
        'market-id': '0',
        size: '0.01',
        price: '3000',
        side: 'sell',
        'stop-loss-trigger': '3210',
      }),
    ).rejects.toThrow('Unsupported')
  })

  it('passes large trade order indexes as query strings', async () => {
    const mock = mockFetch({ ok: true, data: { trades: [] } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('trades', {
      'order-index': '577305177111181113',
    })

    expect(mock.mock.calls[0][0]).toContain('orderIndex=577305177111181113')
  })

  it('passes a relative order expiry to Platform without resolving it in the CLI', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('order', {
      'market-id': '0',
      side: 'buy',
      size: '0.01',
      price: '3000',
      'expires-in': '5m',
    })

    expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({
      expiresIn: '5m',
    })
  })

  it('rejects IOC market and limit order expiry locally', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.stubGlobal('fetch', mock)

    await expect(
      lighterCommand('order', {
        'market-id': '0',
        side: 'buy',
        size: '0.01',
        price: '3000',
        'time-in-force': 'ioc',
        'expires-in': '5m',
      }),
    ).rejects.toThrow('IOC market and limit orders do not accept')

    await expect(
      lighterCommand('order', {
        'market-id': '0',
        side: 'buy',
        type: 'market',
        size: '0.01',
        price: '3000',
        'expires-in': '5m',
      }),
    ).rejects.toThrow('IOC market and limit orders do not accept')
    expect(mock).not.toHaveBeenCalled()
  })

  it('normalizes an explicitly zoned order expiry to UTC', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', mock)

    await lighterCommand('order', {
      'market-id': '0',
      side: 'buy',
      size: '0.01',
      price: '3000',
      'expires-at': '2026-07-26T12:00:00+09:00',
    })

    expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({
      expiresAt: '2026-07-26T03:00:00.000Z',
    })
  })

  it('rejects an order expiry without an explicit timezone', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.stubGlobal('fetch', mock)

    await expect(
      lighterCommand('order', {
        'market-id': '0',
        side: 'buy',
        size: '0.01',
        price: '3000',
        'expires-at': '2026-07-26T12:00:00',
      }),
    ).rejects.toThrow('must include Z or an explicit UTC offset')
    expect(mock).not.toHaveBeenCalled()
  })

  it('rejects multiple order expiry representations', async () => {
    const mock = mockFetch({ ok: true, data: { status: 'succeeded' } })
    vi.stubGlobal('fetch', mock)

    await expect(
      lighterCommand('order', {
        'market-id': '0',
        side: 'buy',
        size: '0.01',
        price: '3000',
        'expires-in': '24h',
        'order-expiry': '1785050939871',
      }),
    ).rejects.toThrow('are mutually exclusive')
    expect(mock).not.toHaveBeenCalled()
  })

  it('does not return unknown status when a read request times out', async () => {
    const timeout = Object.assign(new Error('timeout'), { name: 'TimeoutError' })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout))

    await expect(lighterCommand('markets', {})).rejects.toMatchObject({
      code: 'LIGHTER_REQUEST_TIMEOUT',
      data: {
        timeoutMs: 20_000,
      },
    })

    await expect(lighterCommand('markets', {})).rejects.not.toMatchObject({
      data: {
        status: 'unknown',
      },
    })
  })
})
