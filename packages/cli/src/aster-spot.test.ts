import { afterEach, expect, it, vi } from 'vitest'
import { asterSpotCommand } from './aster-orders.js'

const user = '0x1111111111111111111111111111111111111111'
const signer = '0x2222222222222222222222222222222222222222'
const symbol = 'ASTERUSDT'
const orderId = '9223372036854775806'
const scope = ['--user', user, '--symbol', symbol]
const market = [
  'order',
  ...scope,
  '--client-order-id',
  'once',
  '--side',
  'BUY',
  '--type',
  'MARKET',
  '--quote-quantity',
  '10.000',
]
const cancel = ['cancel', ...scope, '--order-id', orderId]
const execute = ['--execute', 'true']
const unavailable = () => {
  throw Error('Unexpected network')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('shows exact local Spot order, conditional and cancellation terms before any signed call', async () => {
  vi.stubGlobal('fetch', unavailable)
  expect(await asterSpotCommand(market)).toMatchObject({
    status: 'requires_confirmation',
    user,
    params: { symbol, quoteOrderQty: '10.000' },
  })
  expect(
    await asterSpotCommand([
      'order',
      ...scope,
      '--client-order-id',
      'exit',
      '--side',
      'SELL',
      '--type',
      'STOP',
      '--quantity',
      '1.1',
      '--price',
      '2',
      '--stop-price',
      '2.01',
      '--time-in-force',
      'GTC',
    ]),
  ).toMatchObject({
    status: 'requires_confirmation',
    params: { stopPrice: '2.01', price: '2', quantity: '1.1', timeInForce: 'GTC' },
  })
  expect(await asterSpotCommand(cancel)).toMatchObject({
    status: 'requires_confirmation',
    params: { orderId },
  })
})

it('rejects ambiguous, unsupported, re-routed and incorrectly scoped writes before wallet access', async () => {
  vi.stubGlobal('fetch', unavailable)
  for (const args of [
    [...market, '--quantity', '100'],
    [...market, '--price', '1'],
    [...market, '--side', 'SELL'],
    market.map((v) => (v === 'BUY' ? 'SELL' : v)),
    market.map((v) => (v === '10.000' ? '0' : v)),
    market.map((v) => (v === symbol ? 'TESTUSDT' : v)),
    [...market, '--base-url', 'https://example.com'],
    [...market, '--private-key', 'x'],
    [...market, '--reduce-only', 'true'],
    [...market, '--execute', 'false'],
    [...cancel, '--client-order-id', 'once'],
    [...cancel, '--order-id', '2'],
    ['account', ...execute],
  ])
    await expect(asterSpotCommand(args)).rejects.toThrow('Usage:')
})

it('reads the native Spot book without a wallet or login', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url !== 'https://sapi.asterdex.com/api/v3/depth?symbol=ASTERUSDT&limit=20') unavailable()
    return Response.json({ bids: [['1', '5']], asks: [['2', '2']] })
  })
  expect(await asterSpotCommand(['book', '--symbol', symbol])).toMatchObject({
    product: 'spot',
    symbol,
    data: { asks: [['2', '2']] },
  })
})

// Exchange accepts only the exact payload the simulated managed wallet signed.
function exchange(mode: 'ready' | 'denied' | 'policy' | 'timeout' | 'mismatch') {
  vi.stubEnv('WALLET_API_URL', 'https://platform.test')
  vi.stubEnv('WALLET_API_TOKEN', 'fake')
  vi.stubEnv('INSTANCE_ID', 'own')
  let signed = ''
  let placed = 0
  let status = 'NEW'
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    if (url.origin === 'https://platform.test') {
      if (init.redirect !== 'error') unavailable()
      if (url.pathname === '/v1/instances/own/wallet/ensure')
        return Response.json({ ok: true, data: { address: signer } })
      if (url.pathname === '/v1/instances/own/wallet/sign-typed-data') {
        if (mode === 'policy') return Response.json({ ok: false }, { status: 403 })
        const body = JSON.parse(String(init.body))
        if (
          body.domain.name !== 'AsterSignTransaction' ||
          body.domain.chainId !== 1666 ||
          body.intent.chainId !== 'eip155:1666'
        )
          unavailable()
        signed = body.message.msg
        return Response.json({ ok: true, data: { address: signer, signature: '0x1234' } })
      }
    }
    const form = String(init.body ?? url.search.slice(1))
    const fields = new URLSearchParams(form)
    if (
      url.origin !== 'https://sapi.asterdex.com' ||
      init.redirect !== 'error' ||
      form !== `${signed}&signature=0x1234` ||
      fields.get('user') !== user ||
      fields.get('signer') !== signer
    )
      unavailable()
    if (url.pathname === '/api/v3/account' && init.method === 'GET')
      return Response.json({ canTrade: mode !== 'denied', balances: [] })
    if (url.pathname !== '/api/v3/order' || fields.get('symbol') !== symbol) unavailable()
    if (init.method === 'POST') {
      placed++
      if (mode === 'timeout') throw Error('timeout')
      if (
        fields.get('quoteOrderQty') !== '10.000' ||
        fields.has('quantity') ||
        fields.get('newClientOrderId') !== 'once'
      )
        unavailable()
    } else if (init.method === 'DELETE' && fields.get('orderId') === orderId) status = 'CANCELED'
    else if (init.method !== 'GET' || fields.get('origClientOrderId') !== 'once') unavailable()
    const client = mode === 'mismatch' ? 'other' : 'once'
    return new Response(
      `{"orderId":${orderId},"clientOrderId":"${client}","side":"BUY","type":"MARKET","symbol":"${symbol}","status":"${status}"}`,
    )
  })
  return () => placed
}
it('uses the Spot signer for a single reviewed order and preserves large numeric IDs through lookup and cancellation', async () => {
  const placed = exchange('ready')
  expect(await asterSpotCommand([...market, ...execute])).toMatchObject({
    data: { orderId, status: 'NEW' },
  })
  expect(await asterSpotCommand(['status', ...scope, '--client-order-id', 'once'])).toMatchObject({
    data: { orderId, status: 'NEW' },
  })
  expect(await asterSpotCommand([...cancel, ...execute])).toMatchObject({
    data: { orderId, status: 'CANCELED' },
  })
  expect(placed()).toBe(1)
})
it('blocks order entry without account rights and never retries an uncertain or wrong receipt', async () => {
  for (const mode of ['policy', 'denied'] as const) {
    const denied = exchange(mode)
    await expect(asterSpotCommand([...market, ...execute])).rejects.toThrow('access unavailable')
    expect(denied()).toBe(0)
  }
  for (const mode of ['timeout', 'mismatch'] as const) {
    const placed = exchange(mode)
    await expect(asterSpotCommand([...market, ...execute])).rejects.toThrow('Do not replay')
    expect(placed()).toBe(1)
  }
})
