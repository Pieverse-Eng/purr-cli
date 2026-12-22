import { parseArgs } from 'node:util'
import { requireAddress } from '@pieverseio/purr-core/shared'
import { asterApi } from '@pieverseio/purr-plugin-vendors/aster'
import {
  apiGet,
  apiPost,
  apiDelete,
  resolveCredentials,
  ApiClientError,
} from '@pieverseio/purr-core/api-client'
import { resolveAsterUser } from './aster.js'

const help = `Usage: purr aster spot <command> [options]
  book --symbol <PAIR>
  account
  orders --symbol <PAIR>
  fills --symbol <PAIR> [--order-id <id>]
  status | cancel --symbol <PAIR> (--order-id <id> | --client-order-id <id>)
  order --symbol <PAIR> --side BUY|SELL --type LIMIT|MARKET|STOP|TAKE_PROFIT|STOP_MARKET|TAKE_PROFIT_MARKET
    --client-order-id <id> (--quantity <base> | --quote-quantity <spend for MARKET BUY>)
    [--price <limit>] [--time-in-force GTC|IOC|GTX] [--stop-price <trigger>]

Account reads use --user <main wallet> or ASTER_USER_WALLET.
Order and cancel require --user <main wallet> and preview locally by default.
After explicit confirmation only, add --execute true. Recover with status, never replay.`
const managedHelp = `Usage: purr aster managed readiness
  purr aster managed request --idempotency-key <original>
  purr aster managed spot|perp <command> --connection-version <from readiness>
    account | orders --symbol <PAIR> | fills --symbol <PAIR>
    positions | position-mode (perp only)
    status --symbol <PAIR> (--order-id <id> | --client-order-id <id>)
    cancel --symbol <PAIR> --order-id <id>
    order --symbol <PAIR> --side BUY|SELL --client-order-id <id>
      --type LIMIT|MARKET|STOP|TAKE_PROFIT|STOP_MARKET|TAKE_PROFIT_MARKET
      (--quantity <base> | --quote-quantity <spend for Spot MARKET BUY>)
      [--price <limit>] [--time-in-force GTC|IOC|GTX] [--stop-price <trigger>]
      Perp orders also require --position-side BOTH|LONG|SHORT,
      --working-type MARK_PRICE|CONTRACT_PRICE for triggers and
      --reduce-only true for one-way reductions.
Order and cancel require --idempotency-key <original> and preview by default.
Add --execute true only after confirmation. Never switch to an external account.`
const str = { type: 'string' } as const
const sapi = 'https://sapi.asterdex.com'
const positive = (s: string | undefined) =>
  !!s && /^\d{1,30}(\.\d{1,30})?$/.test(s) && /[1-9]/.test(s)
const record = (data: unknown): data is Record<string, unknown> =>
  !!data && typeof data === 'object' && !Array.isArray(data)

function validOrderId(value: unknown) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) < 1n << 63n
}

function request(command: string, args: string[], managed?: 'spot' | 'perp') {
  const { values: v, tokens } = parseArgs({
    args,
    strict: true,
    tokens: true,
    options: {
      symbol: str,
      user: str,
      side: str,
      type: str,
      quantity: str,
      price: str,
      execute: str,
      'order-id': str,
      'client-order-id': str,
      'quote-quantity': str,
      'time-in-force': str,
      'stop-price': str,
      'connection-version': str,
      'idempotency-key': str,
      'position-side': str,
      'working-type': str,
      'reduce-only': str,
    },
  })
  const write = command === 'order' || command === 'cancel'
  const allowed = new Set<string>()
  const symbolRequired = !['account', 'position-mode', 'positions'].includes(command)
  if (managed) {
    allowed.add('connection-version')
    if (write) allowed.add('idempotency-key')
    if (managed === 'perp' && command === 'order') {
      for (const key of ['position-side', 'working-type', 'reduce-only']) allowed.add(key)
    }
  } else if (command !== 'book') allowed.add('user')
  if (symbolRequired) allowed.add('symbol')
  if (write) allowed.add('execute')
  if (['status', 'cancel'].includes(command) || (!managed && command === 'fills'))
    allowed.add('order-id')
  if (['status', 'order'].includes(command) || (!managed && command === 'cancel'))
    allowed.add('client-order-id')
  if (command === 'order') {
    for (const key of [
      'side',
      'type',
      'quantity',
      'price',
      'quote-quantity',
      'time-in-force',
      'stop-price',
    ])
      allowed.add(key)
  }
  const keys = Object.keys(v)
  if (
    keys.length !== tokens.length ||
    keys.some((key) => !allowed.has(key)) ||
    (v.execute !== undefined && v.execute !== 'true') ||
    (!managed && write && !v.user) ||
    (managed && !/^[0-9a-f]{64}$/.test(v['connection-version'] ?? '')) ||
    (managed && write && !keyPattern.test(v['idempotency-key'] ?? ''))
  )
    throw Error(help)
  const params: Record<string, string> = {}
  if (symbolRequired) {
    if (!v.symbol || !/^[A-Z0-9]{2,40}$/.test(v.symbol) || v.symbol.startsWith('TEST'))
      throw Error(help)
    params.symbol = v.symbol
  }
  const orderId = v['order-id']
  const clientId = v['client-order-id']
  if (orderId !== undefined && !validOrderId(orderId)) throw Error(help)
  if (clientId !== undefined && !/^[A-Za-z0-9_-]{1,36}$/.test(clientId)) throw Error(help)
  if (orderId) params.orderId = orderId
  let method = 'GET'
  let endpoint = '/api/v3/order'
  switch (command) {
    case 'positions':
    case 'position-mode':
      if (managed !== 'perp') throw Error(help)
      break
    case 'book':
      if (managed) throw Error(help)
      endpoint = '/api/v3/depth'
      params.limit = '20'
      break
    case 'account':
      endpoint = '/api/v3/account'
      break
    case 'orders':
      endpoint = '/api/v3/openOrders'
      break
    case 'fills':
      endpoint = '/api/v3/userTrades'
      break
    case 'status':
    case 'cancel':
      if (!!orderId === !!clientId) throw Error(help)
      if (clientId) params.origClientOrderId = clientId
      if (command === 'cancel') method = 'DELETE'
      break
    case 'order': {
      const { type, side, quantity, price } = v
      const quote = v['quote-quantity']
      const tif = v['time-in-force']
      const stop = v['stop-price']
      if (
        !clientId ||
        !type ||
        !['LIMIT', 'MARKET', 'STOP', 'TAKE_PROFIT', 'STOP_MARKET', 'TAKE_PROFIT_MARKET'].includes(
          type,
        ) ||
        (side !== 'BUY' && side !== 'SELL')
      )
        throw Error(help)
      method = 'POST'
      Object.assign(params, { type, side, newClientOrderId: clientId })
      const conditional = type !== 'LIMIT' && type !== 'MARKET'
      if (managed === 'perp') {
        const leg = v['position-side']
        const working = v['working-type']
        if (!leg || !['BOTH', 'LONG', 'SHORT'].includes(leg) || quote !== undefined)
          throw Error(help)
        params.positionSide = leg
        if (v['reduce-only'] !== undefined) {
          if (leg !== 'BOTH' || v['reduce-only'] !== 'true') throw Error(help)
          params.reduceOnly = 'true'
        }
        if (conditional) {
          if (!working || !['MARK_PRICE', 'CONTRACT_PRICE'].includes(working)) throw Error(help)
          params.workingType = working
        } else if (working !== undefined) throw Error(help)
      }
      if (quote !== undefined) {
        if (quantity !== undefined || side !== 'BUY' || type !== 'MARKET' || !positive(quote))
          throw Error(help)
        params.quoteOrderQty = quote
      } else {
        if (!quantity || !positive(quantity)) throw Error(help)
        params.quantity = quantity
      }
      if (type === 'LIMIT' || type === 'STOP' || type === 'TAKE_PROFIT') {
        if (!price || !positive(price)) throw Error(help)
        params.price = price
      } else if (price !== undefined) throw Error(help)
      if (type === 'LIMIT' && !tif) throw Error(help)
      if (tif !== undefined) {
        if (price === undefined || !['GTC', 'IOC', 'GTX'].includes(tif)) throw Error(help)
        params.timeInForce = tif
      }
      if (conditional) {
        if (!stop || !positive(stop)) throw Error(help)
        params.stopPrice = stop
      } else if (stop !== undefined) throw Error(help)
      break
    }
    default:
      throw Error(help)
  }
  return {
    params,
    method,
    endpoint,
    write,
    execute: v.execute === 'true',
    user: v.user,
    version: v['connection-version'],
    key: v['idempotency-key'],
  }
}

export async function asterSpotCommand([command, ...args]: string[]) {
  if ((!command || ['help', '--help', '-h'].includes(command)) && !args.length) return help
  let selected: ReturnType<typeof request>
  try {
    selected = request(command, args)
  } catch {
    throw Error(help)
  }
  const { params, method, endpoint, write, execute } = selected
  if (command === 'book') {
    const response = await fetch(`${sapi}${endpoint}?${new URLSearchParams(params)}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    const data: unknown = await response.json()
    if (!response.ok || !record(data) || !Array.isArray(data.bids) || !Array.isArray(data.asks))
      throw Error('Aster Spot book unavailable')
    return { symbol: params.symbol, product: 'spot', data }
  }
  const user = requireAddress(
    resolveAsterUser(selected.user === undefined ? {} : { user: selected.user }),
    'user',
  )
  const review = { venue: 'aster', product: 'spot', mode: 'live', action: command, user, params }
  if (write && !execute) return { ...review, status: 'requires_confirmation' }
  // Signed reads and execution always use the managed wallet and the same mainnet product.
  const signed = (method: string, endpoint: string, params: Record<string, string>) =>
    asterApi({ method, endpoint, user, params, baseUrl: sapi })
  if (command === 'order') {
    const account = await signed('GET', '/api/v3/account', {}).catch(() => null)
    if (!record(account) || account.canTrade !== true || !Array.isArray(account.balances))
      throw Error('Aster Spot trading access unavailable')
  }
  const data = await signed(method, endpoint, params).catch(() => {
    throw Error(
      write
        ? 'Aster Spot outcome unknown. Check status with the original ID. Do not replay.'
        : 'Aster Spot read unavailable',
    )
  })
  if (record(data) && typeof data.code === 'number' && data.code < 0)
    throw Error(`Aster Spot error ${data.code}. Check status before any retry.`)
  if (write || command === 'status') {
    const clientId = params.newClientOrderId ?? params.origClientOrderId
    if (
      !record(data) ||
      data.symbol !== params.symbol ||
      typeof data.status !== 'string' ||
      !validOrderId(data.orderId) ||
      (params.orderId && String(data.orderId) !== params.orderId) ||
      (clientId && data.clientOrderId !== clientId) ||
      (command === 'order' && (data.side !== params.side || data.type !== params.type))
    ) {
      throw Error(
        'Unverified Aster Spot receipt. Check status with the original ID. Do not replay.',
      )
    }
  } else if (
    command === 'account' ? !record(data) || !Array.isArray(data.balances) : !Array.isArray(data)
  ) {
    throw Error('Aster Spot account data unavailable')
  }
  return { ...review, data }
}

const keyPattern = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,128}$/
type Result = { ok: boolean; data?: unknown }
const options = { timeoutMs: 15000, redirect: 'error' as const }
function unwrap(value: Result) {
  if (value?.ok !== true || value.data == null) throw Error('Invalid Aster managed response')
  return value.data
}

function parseManaged([product, command, ...args]: string[]) {
  if (product === 'readiness' && command === undefined) return { kind: 'readiness' as const }
  if (
    product === 'request' &&
    command === '--idempotency-key' &&
    args.length === 1 &&
    keyPattern.test(args[0])
  )
    return { kind: 'request' as const, key: args[0] }
  if (product !== 'spot' && product !== 'perp') throw Error(managedHelp)
  return { kind: 'operation' as const, product, command, ...request(command, args, product) }
}

export async function asterManagedCommand(args: string[]) {
  if (!args.length || (args.length === 1 && ['--help', 'help', '-h'].includes(args[0])))
    return managedHelp
  let selected: ReturnType<typeof parseManaged>
  try {
    selected = parseManaged(args)
  } catch {
    throw Error(managedHelp)
  }
  const { instanceId } = resolveCredentials()
  const root = `/v1/instances/${encodeURIComponent(instanceId)}`
  const base = `${root}/aster-pro`
  const accessDenied = Error(
    'Aster account changed or trading permissions unavailable. Refresh readiness.',
  )
  try {
    if (selected.kind === 'request') {
      const receipt = unwrap(
        await apiGet<Result>(
          `${root}/trading/aster-pro/requests/${encodeURIComponent(selected.key)}?by=idempotency-key`,
          options,
        ),
      )
      if (
        !record(receipt) ||
        typeof receipt.requestId !== 'string' ||
        typeof receipt.state !== 'string' ||
        typeof receipt.operation !== 'string' ||
        !/^(POST|DELETE) \/f?api\/v3\/order$/.test(receipt.operation)
      )
        throw Error()
      return receipt
    }
    if (selected.kind === 'readiness') {
      const data = unwrap(await apiGet<Result>(`${base}/readiness`, options))
      if (!record(data) || data.venue !== 'aster') throw Error()
      return data
    }
    const { product, command, params, version, key, write, execute } = selected
    if (!version) throw Error()
    const url = `${base}/${product}`
    const headers: Record<string, string> = { 'X-Terminal-Connection-Version': version }
    const review = {
      venue: 'aster',
      product,
      mode: 'live',
      account: 'managed',
      action: command,
      params,
      connectionVersion: version,
    }
    const query = new URLSearchParams(params)
    if (!write) {
      let route = command === 'account' && product === 'spot' ? 'balances' : command
      if (command === 'status') {
        route = params.orderId ? `orders/${params.orderId}` : 'orders/lookup'
        query.delete('orderId')
      }
      const data = unwrap(
        await apiGet<Result>(`${url}/${route}${query.size ? `?${query}` : ''}`, {
          ...options,
          headers,
        }),
      )
      if (
        command === 'status' &&
        (!record(data) ||
          data.symbol !== params.symbol ||
          !validOrderId(data.orderId) ||
          typeof data.status !== 'string' ||
          (params.orderId && String(data.orderId) !== params.orderId) ||
          (params.origClientOrderId && data.clientOrderId !== params.origClientOrderId))
      )
        throw Error()
      return { ...review, data }
    }
    if (!key) throw Error()
    const draft = { ...review, idempotencyKey: key }
    if (!execute) return { ...draft, status: 'requires_confirmation' }
    const ready = unwrap(await apiGet<Result>(`${base}/readiness`, options))
    const steps = record(ready) ? ready.steps : null
    if (
      !record(ready) ||
      ready.venue !== 'aster' ||
      ready.connectionVersion !== version ||
      (ready.tradingMode !== 'full' && ready.tradingMode !== 'close_only') ||
      !Array.isArray(steps) ||
      !['enable', 'open_account'].every((id) =>
        steps.some((step: unknown) => record(step) && step.id === id && step.status === 'complete'),
      )
    )
      throw accessDenied
    const exit =
      product === 'perp' &&
      (params.reduceOnly === 'true' ||
        (params.positionSide === 'LONG' && params.side === 'SELL') ||
        (params.positionSide === 'SHORT' && params.side === 'BUY'))
    if (command === 'order' && !exit && (ready.status !== 'ready' || ready.tradingMode !== 'full'))
      throw accessDenied
    headers['Idempotency-Key'] = key
    const data = unwrap(
      command === 'cancel'
        ? await apiDelete<Result>(`${url}/orders/${params.orderId}?symbol=${params.symbol}`, {
            ...options,
            headers,
          })
        : await apiPost<Result>(`${url}/orders`, params, { ...options, headers }),
    )
    if (!record(data) || typeof data.requestId !== 'string' || typeof data.state !== 'string')
      throw Error()
    if (data.state === 'submitted') {
      const order = data.upstream
      // Aster may return a minimal acknowledgement. Never present another
      // order's response as evidence for this review.
      if (
        !record(order) ||
        !validOrderId(order.orderId) ||
        (order.symbol !== undefined && order.symbol !== params.symbol) ||
        (params.orderId && String(order.orderId) !== params.orderId) ||
        (params.newClientOrderId &&
          order.clientOrderId !== undefined &&
          order.clientOrderId !== params.newClientOrderId)
      )
        throw Error()
    }
    return { ...draft, data }
  } catch (error) {
    if (error === accessDenied) throw error
    if (error instanceof ApiClientError && [401, 403].includes(error.status))
      throw Error('Aster managed access denied')
    if (selected.kind === 'operation' && selected.write && selected.execute)
      throw Error(
        'Unverified Aster outcome. Query managed request with the original idempotency key. Do not replay.',
      )
    throw Error('Aster managed data unavailable or inconsistent')
  }
}
