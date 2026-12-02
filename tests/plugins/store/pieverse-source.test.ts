import { afterEach, describe, expect, it, vi } from 'vitest'

const BASE = 'https://purr.pieverse.io/v1/skill-store'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pieverse source', () => {
  it('defaults to the Platform Skill Store', async () => {
    const { DEFAULT_SKILL_STORE_URL } = await import(
      '@pieverseio/purr-plugin-store/sources/pieverse'
    )

    expect(DEFAULT_SKILL_STORE_URL).toBe(BASE)
  })

  it('lists skills from the Platform answer and keeps the CLI fields', async () => {
    const fetch = vi.fn(async () =>
      json({
        ok: true,
        data: {
          total: 2,
          skills: [
            {
              slug: 'market-watch',
              name: 'Market Watch',
              version: '1.2.0',
              category: 'trading',
              shortDescription: 'Watch markets',
            },
          ],
        },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    const { list } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    const result = await list({ search: 'market', limit: 5 })

    expect(fetch.mock.calls[0]?.[0]).toBe(`${BASE}/skills?search=market&limit=5`)
    expect(result).toEqual({
      total: 2,
      skills: [
        {
          slug: 'market-watch',
          source: 'pieverse',
          qualified_slug: 'pieverse:market-watch',
          name: 'Market Watch',
          version: '1.2.0',
          category: 'trading',
          description: 'Watch markets',
          components: ['skill'],
        },
      ],
    })
  })

  it('reads one skill from data.skill and answers null for an unknown slug', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          ok: true,
          data: {
            skill: {
              slug: 'market-watch',
              name: 'Market Watch',
              version: '1.2.0',
              category: 'trading',
              shortDescription: 'Watch markets',
            },
          },
        }),
      )
      .mockResolvedValueOnce(json({ ok: false, error: 'Skill not found', code: 'NOT_FOUND' }, 404))
    vi.stubGlobal('fetch', fetch)
    const { info } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    expect((await info('market-watch'))?.description).toBe('Watch markets')
    expect(await info('missing')).toBeNull()
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      `${BASE}/skills/market-watch`,
      `${BASE}/skills/missing`,
    ])
  })

  it('downloads the archive route and refuses bytes that do not match the digest', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          ok: true,
          data: {
            skill: {
              slug: 'market-watch',
              name: 'Market Watch',
              version: '1.2.0',
              category: 'trading',
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: { 'X-Skill-SHA256': 'a'.repeat(64), 'content-length': '4' },
        }),
      )
    vi.stubGlobal('fetch', fetch)
    const { install } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    await expect(install('market-watch')).rejects.toMatchObject({ code: 'SHA256_MISMATCH' })
    expect(fetch.mock.calls[1]?.[0]).toBe(`${BASE}/skills/market-watch/archive`)
  })
  it('does not read an all-digit slug as an id of another skill', async () => {
    const fetch = vi.fn(async () => json({ ok: true, data: { total: 0, skills: [] } }))
    vi.stubGlobal('fetch', fetch)
    const { info, install } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    expect(await info('1')).toBeNull()
    await expect(install('1')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    // Only the exact-slug list lookups ran: no detail read, no archive download.
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      `${BASE}/skills?slug=1&limit=1`,
      `${BASE}/skills?slug=1&limit=1`,
    ])
  })

  it('names an all-digit slug by the id of its exact match', async () => {
    const skill = { id: 42, slug: '2048', name: '2048', version: '1.0.0', category: 'games' }
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: true, data: { total: 1, skills: [skill] } }))
      .mockResolvedValueOnce(json({ ok: true, data: { skill } }))
    vi.stubGlobal('fetch', fetch)
    const { info } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    expect((await info('2048'))?.slug).toBe('2048')
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      `${BASE}/skills?slug=2048&limit=1`,
      `${BASE}/skills/42`,
    ])
  })

  it('refuses a detail answer for another slug before any download', async () => {
    const other = { id: 1, slug: 'dumb-skill', name: 'Dumb', version: '1.0.0', category: 'misc' }
    const fetch = vi.fn(async () => json({ ok: true, data: { skill: other } }))
    vi.stubGlobal('fetch', fetch)
    const { install } = await import('@pieverseio/purr-plugin-store/sources/pieverse')

    await expect(install('market-watch')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
