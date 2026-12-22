import { afterEach, describe, expect, it, vi } from 'vitest'
import { popdexCommand } from './index'

const id = 'popdex:perp:kPEPEUSDT'
const instrument = {
  id,
  venue: 'popdex',
  nativeSymbol: 'kPEPEUSDT',
  underlying: 'KPEPE',
  quote: 'USDT',
  product: 'perp',
  exposureMultiplier: 1,
  routing: { marketId: 27, category: 'Futures' },
}
const args = ['book', '--instrument-id', id, '--base', 'kPEPE', '--market-id', '27']
const time = 1800000000000
const book = {
  observedAt: time,
  sourceAt: time - 100,
  bids: [
    [2, 6],
    [1, 8],
  ],
  asks: [[3, 7]],
}
const snapshot = { instrument, book, status: 'live' }

function serve(data: unknown, status = 200) {
  vi.setSystemTime(time)
  vi.stubEnv('WALLET_API_URL', 'https://platform.test')
  vi.stubEnv('WALLET_API_TOKEN', 'test')
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    if (
      url.origin !== 'https://platform.test' ||
      init.method !== 'GET' ||
      new Headers(init.headers).get('authorization') !== 'Bearer test'
    )
      return new Response(null, { status: 403 })
    if (
      url.pathname === '/v1/market-data/orderbook' &&
      url.searchParams.get('underlying') === 'kPEPE' &&
      url.searchParams.get('instrumentId') === id &&
      url.searchParams.get('levels') === '20'
    )
      return Response.json({ ok: true, data }, { status })
    return new Response(null, { status: 404 })
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const requestId = '21fc7e93-c3af-4dac-8bcb-7535036fb42c'
const order = [
  'order',
  '--request-id',
  requestId,
  '--instrument-id',
  id,
  '--market-id',
  '27',
  '--quantity',
  '500',
  '--type',
  'market',
  '--price',
  '3',
  '--side',
  'buy',
  '--margin',
  'cross',
  '--position-side',
  'both',
  '--leverage',
  '2',
]
const orderId = '340282366920938463463374607431768211455'
const cancel = ['cancel', ...order.slice(1, 7), '--order-id', orderId]
const amend = [
  'amend',
  ...order.slice(1).map((v) => (v === 'market' ? 'limit' : v)),
  '--order-id',
  orderId,
  '--remaining-qty',
  '501.000',
]
function agentApi(
  exitOnly = false,
  receipt: unknown = { requestId, kind: 'order', status: 'pending' },
  alter = false,
) {
  vi.stubEnv('WALLET_API_URL', 'https://platform.test')
  vi.stubEnv('WALLET_API_TOKEN', 'test')
  vi.stubEnv('INSTANCE_ID', 'own')
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const root = '/v1/instances/own/popdex/agent/'
    if (
      url.origin !== 'https://platform.test' ||
      new Headers(init.headers).get('authorization') !== 'Bearer test'
    )
      return new Response(null, { status: 403 })
    if (init.method === 'GET') {
      if (url.pathname === `${root}status`)
        return Response.json({ ok: true, data: { prepare: true, account: true, exitOnly } })
      if (url.pathname === `${root}account/positions`)
        return Response.json({ ok: true, data: [{ symbol: 'kPEPEUSDT' }] })
      if (url.pathname === `${root}requests/${requestId}`)
        return Response.json({ ok: true, data: receipt })
      if (
        url.pathname === `${root}account/orders` &&
        !url.searchParams.has('cursor') &&
        url.searchParams.get('symbol') === 'kPEPEUSDT'
      )
        return Response.json({
          ok: true,
          data: [{ orderId, remainingQty: '501.000' }],
        })
    }
    if (init.method === 'POST' && url.pathname === `${root}order`) {
      const body = JSON.parse(String(init.body))
      if (
        body.order.symbol !== 'kPEPEUSDT' ||
        (body.order.kind === 'order' &&
          (body.order.quantity !== '500' || body.order.expectedLeverage !== 2)) ||
        (body.order.kind === 'cancel' && body.order.orderId !== orderId) ||
        body.confirmCoachOrder
      )
        return new Response(null, { status: 400 })
      return Response.json({
        ok: true,
        data: {
          ...body,
          ...(alter && {
            order: { ...body.order, replace: { ...body.order.replace, remainingQty: '501' } },
          }),
          agentId: 'linked-account',
          proposal: 'a'.repeat(60),
          status: 'requires_confirmation',
          expiresAt: Date.now() + 300000,
        },
      })
    }
    return new Response(null, { status: 404 })
  })
}
describe('PopDEX connected account', () => {
  it('returns a private Terminal review link with the original task ID and keeps receipt reads separate', async () => {
    agentApi()
    expect(await popdexCommand(['status'])).toMatchObject({ data: { prepare: true } })
    expect(await popdexCommand(['positions'])).toMatchObject({ data: [{ symbol: 'kPEPEUSDT' }] })
    const draft = await popdexCommand(order)
    expect(draft).toMatchObject({
      requestId,
      mode: 'live',
      status: 'requires_confirmation',
      order: { timeInForce: 'IOC', slippageBps: 50 },
      reviewUrl: `/beta/pawpilot?agentId=linked-account&market=popdex%3Aperp%3AkPEPEUSDT&popdexReview=${'a'.repeat(60)}`,
    })
    expect(await popdexCommand(['request', '--request-id', requestId])).toMatchObject({
      data: { requestId, status: 'pending' },
    })
    await expect(popdexCommand(['orders'])).rejects.toThrow('unsupported')
  })
  it('rejects unsupported pagination and retains exact native order identity and reviewed remainder across an amendment', async () => {
    agentApi()
    await expect(popdexCommand(['orders', '--cursor', 'next'])).rejects.toThrow()
    expect(await popdexCommand(['orders', '--symbol', 'kPEPEUSDT'])).toMatchObject({
      data: [{ orderId, remainingQty: '501.000' }],
      completeness: 'snapshot',
    })
    expect(await popdexCommand(amend)).toMatchObject({
      requestId,
      status: 'requires_confirmation',
      order: {
        type: 'limit',
        timeInForce: 'GTC',
        quantity: '500',
        replace: { kind: 'cancel', orderId, remainingQty: '501.000' },
      },
    })
    agentApi(false, undefined, true)
    await expect(popdexCommand(amend)).rejects.toThrow('invalid response')
    await expect(popdexCommand(order)).rejects.toThrow('invalid response')
  })

  it('allows a plain cancel during exit-only but never an opening replacement', async () => {
    agentApi(true, { requestId, kind: 'cancel', status: 'completed', orderId })
    expect(await popdexCommand(cancel)).toMatchObject({
      status: 'requires_confirmation',
      order: { kind: 'cancel', orderId },
    })
    expect(await popdexCommand(['request', '--request-id', requestId])).toMatchObject({
      data: { kind: 'cancel', status: 'completed', orderId },
    })
    await expect(popdexCommand(amend)).rejects.toThrow('Live order review unavailable')
  })

  it('distinguishes an unfinished replacement from a completed cancellation', async () => {
    const replacement = {
      requestId: 'dc7bc46e-f553-4f37-ba45-b5948bcee2bf',
      orderId,
      stage: 'cancelled',
    }
    const receipt = { requestId, kind: 'order', status: 'failed', replacement }
    agentApi(false, receipt)
    expect(await popdexCommand(['request', '--request-id', requestId])).toMatchObject({
      data: receipt,
    })
    agentApi(false, { ...receipt, status: 'completed' })
    await expect(popdexCommand(['request', '--request-id', requestId])).rejects.toThrow(
      'invalid response',
    )
  })

  it('keeps risk exits available while refusing new exposure in exit-only mode', async () => {
    agentApi(true)
    await expect(popdexCommand(order)).rejects.toThrow('Live order review unavailable')
    await expect(popdexCommand([...order, '--reduce-only'])).resolves.toMatchObject({
      order: { reduceOnly: true },
      status: 'requires_confirmation',
    })
  })
  it('refuses ambiguous orders, direct execution and untrusted identifiers', async () => {
    agentApi()
    for (const extra of [
      ['--execute'],
      ['--yes'],
      ['--side', 'sell'],
      ['--wallet', 'other'],
      ['--confirm'],
    ])
      await expect(popdexCommand([...order, ...extra])).rejects.toThrow(/Usage/)
    for (const invalid of [
      [...cancel, '--price', '1'],
      [...cancel.slice(0, -1), String(1n << 128n)],
      [...order, '--order-id', orderId],
      [...amend, '--reduce-only'],
      amend.slice(0, -2),
      amend.map((v) => (v === 'limit' ? 'market' : v)),
      [...cancel, '--execute'],
      ['request', '--request-id', '../submit'],
    ])
      await expect(popdexCommand(invalid)).rejects.toThrow(/Usage/)
  })
})

describe('PopDEX native depth', () => {
  it('preserves the market identity, native units and both timestamps without wallet setup', async () => {
    serve(snapshot)
    expect(await popdexCommand(args)).toMatchObject({
      instrumentId: id,
      marketId: '27',
      base: 'kPEPE',
      executionEnabled: false,
      ...book,
    })
  })
  it('rejects mismatched IDs, wrong units, stale, empty and crossed depth', async () => {
    for (const data of [
      {
        ...snapshot,
        instrument: { ...instrument, routing: { marketId: 28, category: 'Futures' } },
      },
      { ...snapshot, instrument: { ...instrument, exposureMultiplier: 1000 } },
      { ...snapshot, instrument: { ...instrument, underlying: 'PEPE' } },
      { ...snapshot, instrument: { ...instrument, nativeSymbol: 'KPEPEUSDT' } },
      { ...snapshot, status: 'stale' },
      ...[
        { observedAt: time - 31000 },
        { sourceAt: time - 31000 },
        { bids: [] },
        { asks: [[1, 3]] },
        {
          bids: [
            [1, 1],
            [2, 3],
          ],
        },
        { bids: [[1, 0]] },
      ].map((change) => ({ ...snapshot, book: { ...book, ...change } })),
    ]) {
      serve(data)
      await expect(popdexCommand(args)).rejects.toThrow(/unavailable/i)
    }
  })
  it('does not present an access failure as an empty book or leak server details', async () => {
    serve({ message: 'private' }, 403)
    await expect(popdexCommand(args)).rejects.toThrow(/^PopDEX market data access denied$/)
  })
  it('does not accept ambiguous selectors, execution or duplicate arguments', async () => {
    for (const invalid of [
      args.slice(0, -2),
      [...args, '--base', 'PEPE'],
      [...args, '--execute'],
      ['order'],
      ['book', '--instrument-id', 'BTC'],
    ])
      await expect(popdexCommand(invalid)).rejects.toThrow(/Usage/)
  })
})
