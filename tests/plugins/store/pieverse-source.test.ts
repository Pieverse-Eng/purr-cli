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
})
