import {
  apiGet,
  apiPost,
  ApiClientError,
  resolveCredentials,
} from '@pieverseio/purr-core/api-client'
import { isDeepStrictEqual, parseArgs } from 'node:util'

export const commands = `purr popdex status | account | position-mode
purr popdex positions | orders [--symbol <native>]
purr popdex leverage --symbol <native>
purr popdex order --request-id <uuid-v4> --instrument-id <popdex:perp:SYMBOL> --market-id <symbolId>
  --side buy|sell --type market|limit --quantity <native> --price <reference-or-limit>
  --leverage <current> --margin cross|isolated --position-side both|long|short [--reduce-only]
purr popdex amend <same flags as order for an opening limit> --order-id <id> --remaining-qty <current>
purr popdex cancel --request-id <uuid-v4> --instrument-id <popdex:perp:SYMBOL> --market-id <symbolId> --order-id <id>
purr popdex request --request-id <uuid-v4>

Order, amend (cancel then place) and cancel create Live reviews only.
Plain orders only. Market uses IOC with 50 bps slippage. Limit uses GTC. Reuse the same request ID on retries.
Only the owner can confirm in Terminal. For Paper use the Terminal Paper tools.`
const usage = `Usage: ${commands}`
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const native = /^[a-zA-Z0-9_.-]{1,60}USDT$/
const positive = (s: string) => /^\d{1,18}(\.\d{1,18})?$/.test(s) && Number(s) > 0
const validOrderId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,38}$/.test(value) && BigInt(value) < 1n << 128n
const str = { type: 'string' } as const
const readPaths = new Map([
  ['status', 'status'],
  ['account', 'account/overview'],
  ['position-mode', 'account/position-mode'],
  ['positions', 'account/positions'],
  ['orders', 'account/orders'],
])

function parse(command: string, args: string[]) {
  const path = readPaths.get(command)
  if (path && !args.length) return { path }
  if (path && (command === 'orders' || command === 'positions')) {
    const { values, tokens } = parseArgs({
      args,
      tokens: true,
      strict: true,
      options: { symbol: str },
    })
    if (
      tokens.length !== Object.keys(values).length ||
      (values.symbol !== undefined && !native.test(values.symbol))
    )
      throw Error(usage)
    const query = new URLSearchParams(values)
    return { path: `${path}?${query}` }
  }
  if (command === 'leverage' && args.length === 2 && args[0] === '--symbol' && native.test(args[1]))
    return { path: `account/futures-leverage?symbol=${args[1]}` }
  if (!['order', 'amend', 'cancel', 'request'].includes(command)) throw Error(usage)
  if (command === 'request') {
    if (args.length !== 2 || args[0] !== '--request-id' || !uuid.test(args[1])) throw Error(usage)
    return { path: `requests/${args[1]}`, requestId: args[1] }
  }
  const { values: v, tokens } = parseArgs({
    args,
    tokens: true,
    strict: true,
    options: {
      'request-id': str,
      'instrument-id': str,
      'market-id': str,
      'order-id': str,
      'remaining-qty': str,
      side: str,
      type: str,
      quantity: str,
      price: str,
      leverage: str,
      margin: str,
      'position-side': str,
      'reduce-only': { type: 'boolean' },
    },
  })
  const requestId = v['request-id']
  const marketKey = v['instrument-id']
  const symbol = marketKey?.split(':')[2]
  const symbolId = v['market-id']
  if (
    tokens.length !== Object.keys(v).length ||
    !requestId ||
    !uuid.test(requestId) ||
    !symbol ||
    !native.test(symbol) ||
    marketKey !== `popdex:perp:${symbol}` ||
    !symbolId ||
    !/^[1-9]\d{0,4}$/.test(symbolId) ||
    Number(symbolId) > 65535
  )
    throw Error(usage)
  const orderId = v['order-id']
  const remainingQty = v['remaining-qty']
  if (command === 'cancel') {
    if (tokens.length !== 4 || !validOrderId(orderId)) throw Error(usage)
    return {
      path: 'order',
      body: { requestId, marketKey, symbolId, order: { kind: 'cancel' as const, symbol, orderId } },
    }
  }
  let replace: { kind: 'cancel'; orderId: string; remainingQty: string } | undefined
  if (command === 'amend') {
    if (
      !validOrderId(orderId) ||
      !remainingQty ||
      !positive(remainingQty) ||
      v.type !== 'limit' ||
      v['reduce-only']
    )
      throw Error(usage)
    replace = { kind: 'cancel', orderId, remainingQty }
  } else if (orderId !== undefined || remainingQty !== undefined) throw Error(usage)
  if (
    !v.quantity ||
    !positive(v.quantity) ||
    !v.price ||
    !positive(v.price) ||
    !v.side ||
    !['buy', 'sell'].includes(v.side) ||
    !v.type ||
    !['market', 'limit'].includes(v.type) ||
    !v.leverage ||
    !/^[1-9]\d{0,2}$/.test(v.leverage) ||
    Number(v.leverage) > 255 ||
    !v.margin ||
    !['cross', 'isolated'].includes(v.margin) ||
    !v['position-side'] ||
    !['both', 'long', 'short'].includes(v['position-side'])
  )
    throw Error(usage)
  return {
    path: 'order',
    body: {
      requestId,
      marketKey,
      symbolId,
      order: {
        kind: 'order' as const,
        ...(replace && { replace }),
        symbol,
        type: v.type,
        side: v.side,
        quantity: v.quantity,
        price: v.price,
        expectedLeverage: Number(v.leverage),
        isolated: v.margin === 'isolated',
        positionSide: v['position-side'],
        reduceOnly: v['reduce-only'] ?? false,
        timeInForce: 'GTC',
      },
    },
  }
}
type Result = { ok: boolean; data?: unknown }
const row = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
function validReplacement(value: unknown, receipt: Record<string, unknown>) {
  if (
    receipt.kind !== 'order' ||
    !row(value) ||
    !validOrderId(value.orderId) ||
    typeof value.requestId !== 'string' ||
    !uuid.test(value.requestId) ||
    value.requestId === receipt.requestId
  )
    return false
  switch (value.stage) {
    case 'cancel_failed':
    case 'cancelled':
    case 'failed':
      return receipt.status === 'failed'
    case 'cancelling':
    case 'submitting':
      return receipt.status === 'pending' || receipt.status === 'unknown'
    case 'completed':
      return receipt.status === 'completed'
    default:
      return false
  }
}
export async function tradingCommand([command, ...args]: string[]) {
  let selected: ReturnType<typeof parse>
  try {
    selected = parse(command, args)
  } catch {
    throw Error(usage)
  }
  const { instanceId, apiUrl } = resolveCredentials()
  const base = `/v1/instances/${encodeURIComponent(instanceId)}/popdex/agent/`
  const unavailable = Error('Live order review unavailable')
  const options = { timeoutMs: 10000, redirect: 'error' as const }
  try {
    const body = selected.body
    if (body) {
      const status = await apiGet<Result>(`${base}status`, options)
      if (
        !status?.ok ||
        !row(status.data) ||
        status.data.account !== true ||
        status.data.prepare !== true ||
        typeof status.data.exitOnly !== 'boolean' ||
        (status.data.exitOnly && body.order.kind === 'order' && !body.order.reduceOnly)
      )
        throw unavailable
    }
    const result = body
      ? await apiPost<Result>(base + selected.path, body, options)
      : await apiGet<Result>(base + selected.path, options)
    const data = result?.data
    if (result?.ok !== true || data == null) throw Error()
    if (body) {
      if (
        !row(data) ||
        data.status !== 'requires_confirmation' ||
        data.requestId !== body.requestId ||
        data.marketKey !== body.marketKey ||
        data.symbolId !== body.symbolId ||
        typeof data.agentId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(data.agentId) ||
        !isDeepStrictEqual(data.order, body.order) ||
        typeof data.expiresAt !== 'number' ||
        !Number.isSafeInteger(data.expiresAt) ||
        data.expiresAt <= Date.now() ||
        typeof data.proposal !== 'string' ||
        !/^[A-Za-z0-9_-]{40,2048}$/.test(data.proposal)
      )
        throw Error()
      // Only the canonical public API identifies a production Terminal.
      // A local wallet proxy or preview must stay on the caller's own origin.
      const origin = /^https:\/\/purr\.pieverse\.io\/?$/.test(apiUrl) ? 'https://pieverse.io' : ''
      const query = new URLSearchParams({
        agentId: data.agentId,
        market: body.marketKey,
        popdexReview: data.proposal,
      })
      const order = body.order
      return {
        ...body,
        // The order wire format carries a compatibility GTC even for market.
        order:
          order.kind === 'order' && order.type === 'market'
            ? { ...order, timeInForce: 'IOC', slippageBps: 50 }
            : order,
        mode: 'live',
        status: data.status,
        expiresAt: data.expiresAt,
        reviewUrl: `${origin}/beta/pawpilot?${query}`,
      }
    }
    if (
      command === 'status' &&
      (!row(data) ||
        typeof data.account !== 'boolean' ||
        typeof data.prepare !== 'boolean' ||
        typeof data.exitOnly !== 'boolean')
    )
      throw Error()
    if (
      command === 'request' &&
      (!row(data) ||
        data.requestId !== selected.requestId ||
        (data.kind !== 'order' && data.kind !== 'cancel') ||
        typeof data.status !== 'string' ||
        !['pending', 'unknown', 'completed', 'failed'].includes(data.status) ||
        (data.replacement !== undefined && !validReplacement(data.replacement, data)))
    )
      throw Error()
    return {
      venue: 'popdex',
      mode: 'live',
      data,
      ...(command === 'positions' || command === 'orders' ? { completeness: 'snapshot' } : {}),
    }
  } catch (error) {
    if (error === unavailable) throw error
    if (error instanceof ApiClientError) {
      if (error.status === 404)
        throw Error(
          command === 'request'
            ? 'PopDEX receipt not found. Do not retry with a new ID.'
            : 'PopDEX Agent API unsupported',
        )
      if (error.status === 409)
        throw Error('PopDEX request conflict. Check the existing request ID.')
      if (error.status === 403 && row(error.body) && error.body.error === 'connection_required')
        throw Error('PopDEX account connection required')
      if ([401, 403].includes(error.status))
        throw Error('PopDEX Agent access denied or account unavailable')
    }
    throw Error('PopDEX Agent API unavailable or invalid response')
  }
}
