import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFLINE_SHELL_MARKER,
  PAGE_LOAD_WAIT_MS,
  isGatewayError,
  isNeverCached,
  markOfflineShell,
  pageLoad,
  routeRequest,
  selectShellFiles,
  shellCacheName,
  staleShellCaches,
  type RequestLike,
} from './shellPolicy'

const ORIGIN = 'http://127.0.0.1:8905'
const SHELL = new Set(['/index.html', '/assets/index-abc123.js', '/assets/index-def456.css', '/manifest.webmanifest'])

function request(path: string, overrides: Partial<RequestLike> & { range?: boolean } = {}): RequestLike {
  const { range, ...rest } = overrides
  return {
    method: 'GET',
    url: path.startsWith('http') ? path : `${ORIGIN}${path}`,
    mode: 'cors',
    destination: '',
    headers: { has: (name) => range === true && name.toLowerCase() === 'range' },
    ...rest,
  }
}

const route = (path: string, overrides?: Parameters<typeof request>[1]) => routeRequest(request(path, overrides), ORIGIN, SHELL)

describe('routeRequest: what the worker never answers', () => {
  it.each([
    '/api/v1/nodes',
    '/api/v1/health',
    '/api/v1/queue/resolve',
    '/api/v1/files/12/stream?quality=original&t=ticket',
    '/api/v1/nodes/12/cover?size=thumb&t=ticket',
    '/api/v1/ws?t=ticket',
    '/covers/0123abcd',
    '/api',
    '/covers',
  ])('lets %s through to the network', (path) => {
    expect(route(path)).toBe('passthrough')
  })

  it('lets an API page load through, so an OAuth callback reaches the server', () => {
    expect(route('/api/v1/auth/google/callback?code=x', { mode: 'navigate', destination: 'document' })).toBe(
      'passthrough',
    )
  })

  it('never answers an audio request, a range request, or anything carrying a media ticket', () => {
    expect(route('/assets/index-abc123.js', { destination: 'audio' })).toBe('passthrough')
    expect(route('/assets/index-abc123.js', { range: true })).toBe('passthrough')
    expect(route('/assets/index-abc123.js?t=ticket')).toBe('passthrough')
  })

  it('leaves non-GET requests and other origins alone', () => {
    expect(route('/index.html', { method: 'POST' })).toBe('passthrough')
    expect(route('https://coverartarchive.org/release/x/front')).toBe('passthrough')
  })

  it('leaves a same-origin file that is not part of this build alone', () => {
    expect(route('/assets/index-old999.js')).toBe('passthrough')
    expect(route('/tracks')).toBe('passthrough')
  })

  it('treats a shell path with a query string as something else', () => {
    expect(route('/assets/index-abc123.js?v=2')).toBe('passthrough')
  })
})

describe('routeRequest: what the worker does answer', () => {
  it('serves a file from this build out of the cache', () => {
    expect(route('/assets/index-abc123.js')).toBe('shell')
    expect(route('/manifest.webmanifest')).toBe('shell')
  })

  it('handles page loads outside the API, network first', () => {
    expect(route('/', { mode: 'navigate', destination: 'document' })).toBe('navigate')
    expect(route('/some/deep/link', { mode: 'navigate', destination: 'document' })).toBe('navigate')
  })
})

describe('selectShellFiles', () => {
  it('takes the build output minus the worker and source maps, as URL paths', () => {
    expect(
      selectShellFiles(['index.html', 'sw.js', 'assets/index-abc.js', 'assets/index-abc.js.map', 'icons/icon-192.png']),
    ).toEqual(['/assets/index-abc.js', '/icons/icon-192.png', '/index.html'])
  })

  it('never lists anything under an API prefix, even if a build put it there', () => {
    expect(selectShellFiles(['index.html', 'api/v1/nodes', 'covers/abc.jpg'])).toEqual(['/index.html'])
  })

  it('always includes index.html, which an offline launch falls back to', () => {
    expect(selectShellFiles(['assets/a.js'])).toEqual(['/assets/a.js', '/index.html'])
  })
})

describe('isNeverCached', () => {
  it('matches the prefixes as path segments, not as text', () => {
    expect(isNeverCached('/api/v1/x')).toBe(true)
    expect(isNeverCached('/apiary.png')).toBe(false)
    expect(isNeverCached('/coversheet.css')).toBe(false)
  })
})

describe('markOfflineShell', () => {
  it('adds the marker inside <head>, next to the server marker already there', () => {
    const html = '<html><head><meta name="legato-server" content="same-origin"></head><body></body></html>'
    const marked = markOfflineShell(html)
    expect(marked).toContain(`${OFFLINE_SHELL_MARKER}</head>`)
    expect(marked).toContain('legato-server')
  })
})

describe('staleShellCaches', () => {
  it('drops every older shell version and nothing that is not ours', () => {
    const names = [shellCacheName('old1'), shellCacheName('current'), 'someone-elses-cache', shellCacheName('old2')]
    expect(staleShellCaches(names, 'current')).toEqual([shellCacheName('old1'), shellCacheName('old2')])
  })
})

// A blank screen for as long as the network takes to give up, seen on a phone
// on mobile data opening a server's home-only address: the connection to a
// private address hangs there rather than failing.
describe('pageLoad: network first, but not for ever', () => {
  type Answer = { status: number; from: string }
  const server = (status = 200): Answer => ({ status, from: 'server' })
  const SHELL: Answer = { status: 200, from: 'cached shell' }
  const hasShell = () => Promise.resolve<Answer | null>(SHELL)
  const noShell = () => Promise.resolve<Answer | null>(null)

  // A network answer the test settles by hand, or never.
  function pending() {
    let resolve!: (answer: Answer) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<Answer>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  // What the load has answered so far: the answer, an error, or nothing yet.
  function watch(load: Promise<Answer>) {
    const seen: { answer?: Answer; error?: unknown } = {}
    load.then(
      (answer) => (seen.answer = answer),
      (error) => (seen.error = error),
    )
    return seen
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("gives the server's own answer when it comes in time, and never reads the cache", async () => {
    const network = pending()
    const cached = vi.fn(hasShell)
    const seen = watch(pageLoad(network.promise, cached))
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS - 1)
    network.resolve(server())
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.answer).toEqual(server())
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS)
    expect(cached).not.toHaveBeenCalled()
  })

  it('serves the cached shell once the wait is up, while the network still hangs', async () => {
    const seen = watch(pageLoad(pending().promise, hasShell))
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS - 1)
    expect(seen.answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.answer).toEqual(SHELL)
  })

  it('keeps the cached shell it served when the network answers late', async () => {
    const network = pending()
    const seen = watch(pageLoad(network.promise, hasShell))
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS)
    network.resolve(server())
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.answer).toEqual(SHELL)
  })

  it('serves the cached shell at once when the network fails, without waiting', async () => {
    const network = pending()
    const seen = watch(pageLoad(network.promise, hasShell))
    network.reject(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.answer).toEqual(SHELL)
  })

  it("serves the cached shell for a proxy's error page, which has nothing of Legato's in it", async () => {
    for (const status of [502, 503, 504]) {
      const network = pending()
      const seen = watch(pageLoad(network.promise, hasShell))
      network.resolve(server(status))
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.answer).toEqual(SHELL)
    }
  })

  it("passes the server's other answers through, errors included", async () => {
    for (const status of [200, 304, 404, 500]) {
      const network = pending()
      const seen = watch(pageLoad(network.promise, hasShell))
      network.resolve(server(status))
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.answer).toEqual(server(status))
    }
  })

  describe('with nothing cached yet (before the first install)', () => {
    it('waits for the network past the wait, as a page load would without a worker', async () => {
      const network = pending()
      const seen = watch(pageLoad(network.promise, noShell))
      await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS * 10)
      expect(seen.answer).toBeUndefined()
      network.resolve(server())
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.answer).toEqual(server())
    })

    it("passes a proxy's error page through, since there's nothing better", async () => {
      const network = pending()
      const seen = watch(pageLoad(network.promise, noShell))
      network.resolve(server(502))
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.answer).toEqual(server(502))
    })

    it("fails as the network did, which worker.ts turns into the browser's own error", async () => {
      const network = pending()
      const seen = watch(pageLoad(network.promise, noShell))
      network.reject(new TypeError('Failed to fetch'))
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.error).toBeInstanceOf(TypeError)
    })

    it('treats a cache that throws like an empty one', async () => {
      const network = pending()
      const seen = watch(pageLoad(network.promise, () => Promise.reject(new Error('quota'))))
      await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS)
      network.resolve(server())
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.answer).toEqual(server())
    })
  })

  it('names the proxy errors it falls back on', () => {
    expect([502, 503, 504].every(isGatewayError)).toBe(true)
    expect([200, 404, 500, 501].some(isGatewayError)).toBe(false)
  })
})

