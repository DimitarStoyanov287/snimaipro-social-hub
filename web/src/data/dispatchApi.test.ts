import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler, { resetDispatchLimiter, runDispatch, type DispatchEnv } from '../../api/dispatch';

const ENV: DispatchEnv = {
  SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon', GITHUB_DISPATCH_TOKEN: 'ghp_test',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Plan { user?: Response; allowed?: Response; runs?: Response; dispatch?: Response }
function mockFetch(plan: Plan) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/auth/v1/user')) return plan.user ?? json({ email: 'team@snimai.pro' });
    if (url.includes('/rest/v1/allowed_users')) return plan.allowed ?? json([{ email: 'team@snimai.pro' }]);
    if (url.endsWith('/runs?per_page=10')) return plan.runs ?? json({ workflow_runs: [{ status: 'completed' }] });
    if (url.endsWith('/dispatches') && init?.method === 'POST') return plan.dispatch ?? new Response(null, { status: 204 });
    throw new Error(`unexpected ${url}`);
  });
}
const run = (plan: Plan, auth: string | undefined = 'Bearer tok', env = ENV, now = 1_000_000) =>
  runDispatch(auth, { fetch: mockFetch(plan) as unknown as typeof fetch, env, now: () => now });

describe('dispatch function', () => {
  beforeEach(() => resetDispatchLimiter());

  it('dispatches montage.yml on main for an allowed user', async () => {
    const f = mockFetch({});
    const r = await runDispatch('Bearer tok', { fetch: f as unknown as typeof fetch, env: ENV, now: () => 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, dispatched: true });
    const call = f.mock.calls.find(([u]) => String(u).endsWith('/dispatches'))!;
    expect(String(call[0])).toBe('https://api.github.com/repos/DimitarStoyanov287/snimaipro-social-hub/actions/workflows/montage.yml/dispatches');
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ref: 'main' });
    expect((call[1]?.headers as Record<string, string>).Authorization).toBe('Bearer ghp_test');
    const userCall = f.mock.calls.find(([u]) => String(u).endsWith('/auth/v1/user'))!;
    expect((userCall[1]?.headers as Record<string, string>).apikey).toBe('anon');
    const allowCall = f.mock.calls.find(([u]) => String(u).includes('allowed_users'))!;
    expect((allowCall[1]?.headers as Record<string, string>).apikey).toBe('service');
    expect(String(allowCall[0])).toContain('email=eq.team%40snimai.pro');
  });

  it('accepts the NEXT_PUBLIC fallbacks', async () => {
    const env = { SUPABASE_SERVICE_ROLE_KEY: 's', GITHUB_DISPATCH_TOKEN: 't', NEXT_PUBLIC_SUPABASE_URL: 'https://y.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a' };
    expect((await run({}, 'Bearer tok', env)).body.ok).toBe(true);
  });

  it('reports missing server configuration in Bulgarian', async () => {
    const r = await run({}, 'Bearer tok', { ...ENV, GITHUB_DISPATCH_TOKEN: '' });
    expect(r.status).toBe(500);
    expect(r.body.error).toContain('GITHUB_DISPATCH_TOKEN');
  });

  it('rejects a missing or invalid token', async () => {
    expect((await run({}, '')).status).toBe(401);
    expect((await run({}, 'Basic abc')).status).toBe(401);
    const r = await run({ user: json({ msg: 'bad' }, 401) });
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/Влез отново/);
  });

  it('rejects an email that is not in allowed_users', async () => {
    const r = await run({ allowed: json([]) });
    expect(r.status).toBe(403);
  });

  it('rate limits to one dispatch per minute and reports when to retry', async () => {
    const deps = (now: number) => ({ fetch: mockFetch({}) as unknown as typeof fetch, env: ENV, now: () => now });
    expect((await runDispatch('Bearer t', deps(10_000))).status).toBe(200);
    const again = await runDispatch('Bearer t', deps(40_000));
    expect(again.status).toBe(429);
    expect(again.body.retryAfterS).toBe(30);
    expect((await runDispatch('Bearer t', deps(71_000))).status).toBe(200);
  });

  it('does not stack a dispatch while a run is in progress', async () => {
    const f = mockFetch({ runs: json({ workflow_runs: [{ status: 'in_progress' }] }) });
    const r = await runDispatch('Bearer t', { fetch: f as unknown as typeof fetch, env: ENV, now: () => 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, dispatched: false });
    expect(f.mock.calls.some(([u]) => String(u).endsWith('/dispatches'))).toBe(false);
  });

  it('maps GitHub failures to readable errors and never leaks the token', async () => {
    for (const [status, re] of [[401, /токена/], [404, /montage\.yml/], [422, /ръчно/], [500, /500/]] as const) {
      resetDispatchLimiter();
      const r = await run({ dispatch: new Response('{"message":"x"}', { status }) });
      expect(r.status).toBe(502);
      expect(r.body.error).toMatch(re);
      expect(JSON.stringify(r)).not.toContain('ghp_test');
    }
  });

  it('survives network errors', async () => {
    const boom = vi.fn(async () => { throw new Error('net'); });
    const r = await runDispatch('Bearer t', { fetch: boom as unknown as typeof fetch, env: ENV, now: () => 1 });
    expect(r.status).toBe(502);
  });

  it('the Node handler answers 405 to GET and sets JSON through res', async () => {
    const res = { code: 0, body: null as unknown, headers: {} as Record<string, string>,
      status(c: number) { this.code = c; return this; }, setHeader(k: string, v: string) { this.headers[k] = v; }, json(b: unknown) { this.body = b; } };
    await handler({ method: 'GET', headers: {} }, res);
    expect(res.code).toBe(405);
    expect(res.headers.Allow).toBe('POST');
    expect((res.body as { error: string }).error).toMatch(/POST/);
  });
});
