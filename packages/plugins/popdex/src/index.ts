import { ApiClientError, apiGet } from '@pieverseio/purr-core/api-client'
import { commands, tradingCommand } from './trading'
import { parseArgs } from 'node:util'

const usage = `Usage: purr popdex book --instrument-id <popdex:perp:SYMBOL> --base <BASE> --market-id <symbolId>

Read up to 20 levels of a PopDEX USDT perpetual in native units.
Copy all three identifiers from the same discover_markets result. Case matters.
This command requires Platform access but no exchange account.

${commands}`

const maxBookAgeMs = 30_000
type Row = Record<string, unknown>
const record = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const fresh = (value: unknown, now: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(now - value) <= maxBookAgeMs

function validSide(value: unknown, descending: boolean): value is [number, number][] {
  if (!Array.isArray(value) || !value.length || value.length > 20) return false
  return value.every(
    (level, i) =>
      Array.isArray(level) &&
      level.length === 2 &&
      level.every((n) => Number.isFinite(n) && n > 0) &&
      (i === 0 || (descending ? value[i - 1][0] > level[0] : value[i - 1][0] < level[0])),
  )
}

function selectors(args: string[]) {
  try {
    const { values, tokens } = parseArgs({
      args,
      strict: true,
      tokens: true,
      options: {
        'instrument-id': { type: 'string' },
        'market-id': { type: 'string' },
        base: { type: 'string' },
      },
    })
    const instrumentId = values['instrument-id']
    const marketId = values['market-id']
    const base = values.base
    if (
      tokens.length === 3 &&
      instrumentId &&
      /^popdex:perp:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(instrumentId) &&
      marketId &&
      /^[1-9]\d*$/.test(marketId) &&
      Number.isSafeInteger(Number(marketId)) &&
      base &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(base)
    )
      return { instrumentId, marketId, base }
  } catch {
    // Do not reflect arbitrary arguments in errors.
  }
  throw new Error(usage)
}

export async function popdexCommand(argv: string[]) {
  if (!argv.length || (argv.length === 1 && ['help', '--help', '-h'].includes(argv[0])))
    return usage
  if (argv[0] !== 'book') return tradingCommand(argv)
  const { instrumentId, marketId, base } = selectors(argv.slice(1))
  const query = new URLSearchParams({ underlying: base, instrumentId, levels: '20' })
  const result = await apiGet(`/v1/market-data/orderbook?${query}`, {
    timeoutMs: 10000,
    redirect: 'error',
  }).catch((error: unknown) => {
    if (error instanceof ApiClientError && [401, 403].includes(error.status))
      throw new Error('PopDEX market data access denied')
    throw new Error('PopDEX order book unavailable')
  })
  const data = record(result) && result.ok === true && record(result.data) ? result.data : {}
  const { instrument, book } = data
  const now = Date.now()
  if (
    !record(instrument) ||
    instrument.id !== instrumentId ||
    instrument.venue !== 'popdex' ||
    instrument.product !== 'perp' ||
    instrument.quote !== 'USDT' ||
    // Market Data normalizes the lookup ticker. The native symbol and ID stay case-sensitive.
    instrument.underlying !== base.toUpperCase() ||
    typeof instrument.nativeSymbol !== 'string' ||
    instrumentId !== `popdex:perp:${instrument.nativeSymbol}` ||
    instrument.exposureMultiplier !== 1 ||
    !record(instrument.routing) ||
    instrument.routing.marketId !== Number(marketId) ||
    instrument.routing.category !== 'Futures' ||
    data.status !== 'live' ||
    !record(book) ||
    !fresh(book.observedAt, now) ||
    !fresh(book.sourceAt, now) ||
    !validSide(book.bids, true) ||
    !validSide(book.asks, false) ||
    book.bids[0][0] >= book.asks[0][0]
  )
    throw new Error('PopDEX order book unavailable or inconsistent with the selected market')

  return {
    venue: 'popdex',
    product: 'perpetual',
    instrumentId,
    marketId,
    base,
    quoteAsset: 'USDT',
    observedAt: book.observedAt,
    sourceAt: book.sourceAt,
    bids: book.bids,
    asks: book.asks,
    executionEnabled: false,
  }
}
