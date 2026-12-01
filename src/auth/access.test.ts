// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migratedComfortDatabase } from '@/src/comfort/tests/databaseFixture'
import { authorized, issueSession, requireAccess, SESSION_COOKIE, SESSION_SECONDS, PERSONAL_SESSION_COOKIE } from './access'
import { DELETE, GET, POST, PUT } from '../../app/api/auth/session/route'

const token = 'test-only-owner-key-with-over-thirty-two-characters'
const origin = 'http://pod.local:3000'
const now = 1_790_000_000_000
let directory: string

function browserHeaders(session = issueSession(), source = origin) {
  return new Headers({ host: 'pod.local:3000', origin: source, cookie: `${SESSION_COOKIE}=${session}` })
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sleepypod-auth-test-'))
  const databasePath = join(directory, 'configuration.db')
  migratedComfortDatabase(databasePath).close()
  vi.stubEnv('DATABASE_URL', databasePath)
  vi.stubEnv('SLEEPYPOD_AUTH_TOKEN', token)
  vi.useFakeTimers()
  vi.setSystemTime(now)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

describe('controller access', () => {
  it('fails closed when missing configuration or credentials', () => {
    expect(requireAccess(new Request(origin))?.status).toBe(401)
    vi.stubEnv('SLEEPYPOD_AUTH_TOKEN', '')
    expect(requireAccess(new Request(origin))?.status).toBe(503)
    expect(() => issueSession()).toThrow()
  })

  it('accepts native bearer credentials and rejects query-string tokens', () => {
    expect(requireAccess(new Request(origin, { headers: { authorization: `Bearer ${token}` } }))).toBeNull()
    expect(requireAccess(new Request(`${origin}/?token=${token}`))?.status).toBe(401)
    expect(authorized(new Headers({ authorization: `Bearer ${token}wrong` }))).toBe(false)
  })

  it('requires same-origin cookies for writes and same-host cookies for streams', () => {
    expect(authorized(browserHeaders(), 'POST')).toBe(true)
    expect(authorized(browserHeaders(undefined, 'http://10.0.1.99:3000'), 'POST')).toBe(false)
    const headers = browserHeaders()
    headers.delete('origin')
    expect(authorized(headers)).toBe(true)
    expect(authorized(headers, 'POST')).toBe(false)
    expect(authorized(headers, 'GET', true)).toBe(false)
    headers.set('origin', origin)
    headers.set('host', 'pod.local:3001')
    expect(authorized(headers, 'GET', true)).toBe(true)
    headers.set('origin', 'http://attacker.local:3000')
    expect(authorized(headers, 'GET', true)).toBe(false)
  })

  it('rejects tampering, duplicate cookies, expiry and credentials after rotation', () => {
    const session = issueSession()
    expect(authorized(browserHeaders(session))).toBe(true)
    expect(authorized(browserHeaders(session + 'x'))).toBe(false)
    const duplicate = browserHeaders(session)
    duplicate.append('cookie', `${SESSION_COOKIE}=${session}`)
    expect(authorized(duplicate)).toBe(false)
    vi.setSystemTime(now + SESSION_SECONDS * 1000)
    expect(authorized(browserHeaders(session))).toBe(false)
    vi.setSystemTime(now)
    vi.stubEnv('SLEEPYPOD_AUTH_TOKEN', token + '-rotated')
    expect(authorized(browserHeaders(session))).toBe(false)
  })

  it('suppresses old owner browser credentials when a personal scope is present', async () => {
    const headers = browserHeaders()
    headers.set('cookie', `${headers.get('cookie')}; ${PERSONAL_SESSION_COOKIE}=personal-scope`)
    expect(authorized(headers)).toBe(false)
    expect(authorized(headers, 'POST')).toBe(false)
    expect(authorized(headers, 'GET', true)).toBe(false)
    expect(await GET(new Request(origin, { headers })).json()).toMatchObject({ authenticated: false, personalSessionActive: true })
    // An explicit native owner key is separate from browser session state.
    headers.set('authorization', `Bearer ${token}`)
    expect(authorized(headers)).toBe(true)
  })
})

describe('browser session endpoint', () => {
  function login(body: string, source = origin) {
    return POST(new Request(`${origin}/api/auth/session`, {
      method: 'POST', headers: { 'host': 'pod.local:3000', 'origin': source, 'content-type': 'application/json' }, body,
    }))
  }

  it('issues an HttpOnly session without echoing the key', async () => {
    const response = await login(JSON.stringify({ token }))
    expect(response.status).toBe(200)
    const cookie = response.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly; SameSite=Strict')
    expect(cookie).not.toContain(token)
    const request = new Request(origin, { headers: { host: 'pod.local:3000', cookie } })
    expect(await GET(request).json()).toMatchObject({ authenticated: true })
    expect(DELETE(new Request(origin, { method: 'DELETE', headers: browserHeaders() })).headers.get('set-cookie')).toContain('Max-Age=0')
  })

  it('keeps a connection across nights and renews only near expiry', async () => {
    const session = issueSession()
    const headers = browserHeaders(session)
    vi.setSystemTime(now + 2 * 24 * 60 * 60 * 1000)
    expect(await GET(new Request(origin, { headers })).json()).toMatchObject({ authenticated: true, renewalDue: false })
    expect(PUT(new Request(origin, { method: 'PUT', headers })).headers.has('set-cookie')).toBe(false)
    vi.setSystemTime(now + 24 * 24 * 60 * 60 * 1000)
    expect(await GET(new Request(origin, { headers })).json()).toMatchObject({ authenticated: true, renewalDue: true })
    const renewed = PUT(new Request(origin, { method: 'PUT', headers }))
    expect(renewed.status).toBe(204)
    const cookie = renewed.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`Max-Age=${SESSION_SECONDS}`)
    expect(cookie).toContain('HttpOnly; SameSite=Strict')
    expect(cookie).not.toContain(token)
    vi.setSystemTime(now + 31 * 24 * 60 * 60 * 1000)
    expect(authorized(new Headers({ host: 'pod.local:3000', cookie }))).toBe(true)
    expect(PUT(new Request(origin, { method: 'PUT', headers })).status).toBe(401)
  })

  it('rejects cross-site, bearer-only, rotated and duplicate-cookie renewal', () => {
    const session = issueSession(now - 24 * 24 * 60 * 60 * 1000)
    expect(PUT(new Request(origin, { method: 'PUT', headers: browserHeaders(session, 'http://other.local:3000') })).status).toBe(403)
    const headers = browserHeaders(session)
    headers.set('authorization', `Bearer ${token}`)
    expect(PUT(new Request(origin, { method: 'PUT', headers })).status).toBe(401)
    headers.delete('authorization')
    headers.append('cookie', `${SESSION_COOKIE}=${session}`)
    expect(PUT(new Request(origin, { method: 'PUT', headers })).status).toBe(401)
    vi.stubEnv('SLEEPYPOD_AUTH_TOKEN', token + '-rotated')
    expect(PUT(new Request(origin, { method: 'PUT', headers: browserHeaders(session) })).status).toBe(401)
  })

  it('renews scoped owners atomically and cannot revive a signed-out account', async () => {
    vi.stubEnv('SLEEPYPOD_HOUSEHOLD_PREPARATION', '1')
    const loginResponse = await login(JSON.stringify({ token }))
    const cookie = loginResponse.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const headers = new Headers({ host: 'pod.local:3000', origin, cookie })
    vi.setSystemTime(now + 24 * 24 * 60 * 60 * 1000)
    const state = await GET(new Request(origin, { headers })).json()
    headers.set('x-sleepypod-browser-revision', 'stale-revision')
    expect(PUT(new Request(origin, { method: 'PUT', headers })).status).toBe(409)
    headers.set('x-sleepypod-browser-revision', state.browserScopeRevision)
    const renewed = PUT(new Request(origin, { method: 'PUT', headers }))
    expect(renewed.status).toBe(204)
    expect(renewed.headers.getSetCookie()).toHaveLength(2)
    expect(authorized(headers)).toBe(false)
    headers.set('cookie', renewed.headers.getSetCookie().map(value => value.split(';')[0]).join('; '))
    expect(authorized(headers)).toBe(true)
    const renewedState = await GET(new Request(origin, { headers })).json()
    headers.set('x-sleepypod-browser-revision', renewedState.browserScopeRevision)
    expect(DELETE(new Request(origin, { method: 'DELETE', headers })).status).toBe(204)
    expect(PUT(new Request(origin, { method: 'PUT', headers })).status).toBe(401)
  })

  it('rejects invalid tokens, malformed or oversized bodies and cross-site login', async () => {
    expect((await login(JSON.stringify({ token: 'wrong' }))).status).toBe(401)
    expect((await login('{')).status).toBe(400)
    expect((await login('x'.repeat(9000))).status).toBe(413)
    expect((await login(JSON.stringify({ token }), 'https://attacker.example')).status).toBe(403)
  })

  it('only clears personal scope when the owner explicitly exits it', async () => {
    const earlierOwnerLogin = await login(JSON.stringify({ token }))
    expect(earlierOwnerLogin.headers.getSetCookie()).toHaveLength(1)
    expect(earlierOwnerLogin.headers.get('set-cookie')).not.toContain(PERSONAL_SESSION_COOKIE)
    const reconnect = await login(JSON.stringify({ token, exitPersonalSession: true }))
    expect(reconnect.headers.getSetCookie()).toHaveLength(3)
    expect(reconnect.headers.getSetCookie()[2]).toContain(`${PERSONAL_SESSION_COOKIE}=; Path=/;`)
    expect(reconnect.headers.getSetCookie()[2]).toContain('Max-Age=0')
  })
})
