import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { asterManagedCommand } from './aster-orders.js'
const version = 'c'.repeat(64)
const orderId = '9223372036854775806'
const market = ['--symbol', 'ETHUSDT', '--connection-version', version]
const order = [
  'order',
  ...market,
  '--client-order-id',
  'original',
  '--type',
  'MARKET',
  '--side',
  'SELL',
  '--quantity',
  '0.300',
  '--idempotency-key',
  'intent',
]
const spot = ['spot', ...order]
const close = ['perp', ...order, '--position-side', 'BOTH', '--reduce-only', 'true']
const cancel = ['spot', 'cancel', ...market, '--order-id', orderId, '--idempotency-key', 'cancel']
const execute = ['--execute', 'true']

beforeEach(() => {
  vi.stubEnv('INSTANCE_ID', 'own')
  vi.stubEnv('WALLET_API_URL', 'https://platform.test')
  vi.stubEnv('WALLET_API_TOKEN', 'fake')
  vi.stubGlobal('fetch', () => {
    throw Error('Unexpected network')
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function platform(
  tradingMode = 'full',
  connectionVersion = version,
  timeout = false,
  authorized = true,
) {
  const orders = new Map<
    string,
    { requestId: string; state: string; operation: string; upstream: Record<string, string> }
  >()
  let sends = 0
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    const base = '/v1/instances/own'
    const path = url.pathname.slice(base.length)
    if (
      !url.pathname.startsWith(`${base}/`) ||
      url.origin !== 'https://platform.test' ||
      headers.get('authorization') !== 'Bearer fake' ||
      init.redirect !== 'error'
    )
      throw Error('Invalid scope')
    if (init.method === 'GET' && path === '/aster-pro/readiness')
      return Response.json({
        ok: true,
        data: {
          venue: 'aster',
          status: authorized ? 'ready' : 'action_required',
          tradingMode,
          connectionVersion,
          steps: [
            { id: 'enable', status: 'complete' },
            { id: 'open_account', status: authorized ? 'complete' : 'action_required' },
          ],
        },
      })
    if (
      init.method === 'GET' &&
      path === '/trading/aster-pro/requests/intent' &&
      url.searchParams.get('by') === 'idempotency-key'
    ) {
      const prior = orders.get('intent')
      if (!prior) return Response.json({ ok: false }, { status: 404 })
      const { requestId, state, operation, upstream } = prior
      return Response.json({
        ok: true,
        data: { requestId, state, operation, result: { upstream } },
      })
    }
    if (headers.get('x-terminal-connection-version') !== connectionVersion)
      throw Error('Wrong connection')
    if (
      init.method === 'GET' &&
      path === '/aster-pro/spot/orders/lookup' &&
      url.searchParams.get('origClientOrderId') === 'original' &&
      url.searchParams.get('symbol') === 'ETHUSDT'
    )
      return Response.json({ ok: true, data: orders.get('intent')?.upstream })
    const key = headers.get('idempotency-key')
    const product = path.split('/')[2]
    if (!key || !['perp', 'spot'].includes(product)) throw Error('Invalid product or request key')
    const cancellation =
      init.method === 'DELETE' &&
      path === `/aster-pro/spot/orders/${orderId}` &&
      url.searchParams.get('symbol') === 'ETHUSDT'
    if (!cancellation && (init.method !== 'POST' || path !== `/aster-pro/${product}/orders`))
      throw Error('Wrong target')
    sends++
    const upstream = cancellation
      ? { orderId, status: 'CANCELED' }
      : { ...JSON.parse(String(init.body)), orderId, clientOrderId: 'original', status: 'NEW' }
    const data = {
      requestId: `${key}-receipt`,
      state: 'submitted',
      operation: `${init.method} /${product === 'perp' ? 'f' : ''}api/v3/order`,
      upstream,
    }
    orders.set(key, data)
    if (timeout) throw Error('lost reply')
    return Response.json({ ok: true, data })
  })
  return () => sends
}

it('previews exact Spot, perpetual and cancellation terms without signing or contacting a venue', async () => {
  for (const args of [spot, close, cancel]) {
    expect(await asterManagedCommand(args)).toMatchObject({
      account: 'managed',
      connectionVersion: version,
      status: 'requires_confirmation',
      product: args[0],
    })
  }
  for (const args of [
    ['request', '--idempotency-key', '..'],
    [...spot, '--user', 'other'],
    [...spot, '--reduce-only', 'true'],
    [...order],
    close.map((x) => (x === 'BOTH' ? 'SHORT' : x)),
    [...close, '--quote-quantity', '1'],
    ['spot', 'positions', ...market],
    ['spot', 'account', '--connection-version', version, '--execute', 'true'],
  ]) {
    await expect(asterManagedCommand(args)).rejects.toThrow('Usage:')
  }
})

it('keeps the reviewed account and product on submission, lookup and cancellation', async () => {
  const sends = platform()
  expect(await asterManagedCommand(['readiness'])).toMatchObject({
    venue: 'aster',
    connectionVersion: version,
  })
  expect(await asterManagedCommand([...spot, ...execute])).toMatchObject({
    data: {
      state: 'submitted',
      upstream: { quantity: '0.300', side: 'SELL', newClientOrderId: 'original' },
    },
  })
  expect(
    await asterManagedCommand(['spot', 'status', ...market, '--client-order-id', 'original']),
  ).toMatchObject({ data: { orderId, status: 'NEW' } })
  expect(await asterManagedCommand([...cancel, ...execute])).toMatchObject({
    data: { requestId: 'cancel-receipt', upstream: { orderId, status: 'CANCELED' } },
  })
  expect(sends()).toBe(2)
})

it('rejects a changed connection and a Spot sale in close-only, while preserving an exact reduction', async () => {
  const revoked = platform('close_only', version, false, false)
  await expect(asterManagedCommand([...cancel, ...execute])).rejects.toThrow(
    'permissions unavailable',
  )
  expect(revoked()).toBe(0)
  const switched = platform('full', 'd'.repeat(64))
  await expect(asterManagedCommand([...close, ...execute])).rejects.toThrow('account changed')
  expect(switched()).toBe(0)
  const sends = platform('close_only')
  await expect(asterManagedCommand([...spot, ...execute])).rejects.toThrow(
    'permissions unavailable',
  )
  expect(sends()).toBe(0)
  expect(await asterManagedCommand([...close, ...execute])).toMatchObject({
    data: { upstream: { positionSide: 'BOTH', reduceOnly: 'true' } },
  })
  expect(sends()).toBe(1)
})

it('recovers a lost reply by original key without another submission', async () => {
  const sends = platform('full', version, true)
  await expect(asterManagedCommand([...spot, ...execute])).rejects.toThrow('Do not replay')
  expect(await asterManagedCommand(['request', '--idempotency-key', 'intent'])).toMatchObject({
    state: 'submitted',
    operation: 'POST /api/v3/order',
    result: { upstream: { clientOrderId: 'original', orderId } },
  })
  expect(sends()).toBe(1)
})

it('does not attribute an acknowledgement to a different client order', async () => {
  const sends = platform()
  const different = spot.map((value) => (value === 'original' ? 'other-client-id' : value))
  await expect(asterManagedCommand([...different, ...execute])).rejects.toThrow('Do not replay')
  expect(sends()).toBe(1)
})
