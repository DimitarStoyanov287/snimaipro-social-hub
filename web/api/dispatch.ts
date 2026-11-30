// Vercel serverless function (Node runtime): "Start now" for the montage worker.
// POST with the user's Supabase access token in `Authorization: Bearer ...`.
// Flow (docs/ARCHITECTURE.md, v5 "Start now"): verify the token with Supabase, check allowed_users with the
// service role, rate limit, look for a run already in progress, then dispatch .github/workflows/montage.yml on main.
// Self-contained on purpose: Vercel compiles every file in api/ as its own function.

declare const process: { env: Record<string, string | undefined> };

const REPO = 'DimitarStoyanov287/snimaipro-social-hub';
const WORKFLOW = 'montage.yml';
const REF = 'main';
const MIN_GAP_MS = 60_000;

export interface DispatchEnv {
  SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
  GITHUB_DISPATCH_TOKEN?: string;
}

export interface DispatchDeps {
  fetch: typeof fetch;
  env: DispatchEnv;
  now: () => number;
}

export interface DispatchResult {
  status: number;
  body: { ok: boolean; dispatched?: boolean; message?: string; error?: string; retryAfterS?: number };
}

/** In-memory, best effort: a warm function instance remembers the last dispatch. */
let lastDispatchAt = 0;
export function resetDispatchLimiter(): void { lastDispatchAt = 0; }

const fail = (status: number, error: string, extra: Partial<DispatchResult['body']> = {}): DispatchResult => ({ status, body: { ok: false, error, ...extra } });

const trim = (v: string | undefined) => (v ?? '').trim();

export async function runDispatch(authHeader: string | undefined, deps: DispatchDeps): Promise<DispatchResult> {
  const { env } = deps;
  const supaUrl = trim(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/+$/, '');
  const serviceKey = trim(env.SUPABASE_SERVICE_ROLE_KEY);
  const anonKey = trim(env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const ghToken = trim(env.GITHUB_DISPATCH_TOKEN);
  const missing = [
    !supaUrl && 'SUPABASE_URL', !serviceKey && 'SUPABASE_SERVICE_ROLE_KEY', !anonKey && 'SUPABASE_ANON_KEY', !ghToken && 'GITHUB_DISPATCH_TOKEN',
  ].filter(Boolean);
  if (missing.length) return fail(500, `Функцията не е настроена: липсва ${missing.join(', ')}.`);

  const token = /^Bearer\s+(.+)$/i.exec(authHeader ?? '')?.[1]?.trim();
  if (!token) return fail(401, 'Влез отново, за да пуснеш обработката.');

  // 1. Who is this? Supabase checks the signature and expiry.
  let email = '';
  try {
    const r = await deps.fetch(`${supaUrl}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
    if (!r.ok) return fail(401, 'Сесията е изтекла. Влез отново.');
    const user = (await r.json()) as { email?: string };
    email = user.email ?? '';
  } catch {
    return fail(502, 'Не успях да проверя сесията. Опитай след малко.');
  }
  if (!email) return fail(401, 'Сесията е невалидна. Влез отново.');

  // 2. Is the person in the team list? (service role read, RLS is bypassed on purpose)
  try {
    const r = await deps.fetch(`${supaUrl}/rest/v1/allowed_users?select=email&email=eq.${encodeURIComponent(email)}&limit=1`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!r.ok) return fail(502, 'Не успях да проверя достъпа. Опитай след малко.');
    const rows = (await r.json()) as unknown;
    if (!Array.isArray(rows) || rows.length === 0) return fail(403, 'Този имейл няма достъп до Hub-а.');
  } catch {
    return fail(502, 'Не успях да проверя достъпа. Опитай след малко.');
  }

  // 3. At most one dispatch per minute per warm instance.
  const sinceLast = deps.now() - lastDispatchAt;
  if (lastDispatchAt && sinceLast < MIN_GAP_MS) {
    const retryAfterS = Math.max(1, Math.ceil((MIN_GAP_MS - sinceLast) / 1000));
    return fail(429, `Обработката току-що беше пусната. Опитай пак след ${retryAfterS} секунди.`, { retryAfterS });
  }

  const gh = {
    Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'snimai-social-hub',
  };

  // 4. A run that is already going or waiting will pick the work up: do not stack another one.
  try {
    const r = await deps.fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=10`, { headers: gh });
    if (r.ok) {
      const data = (await r.json()) as { workflow_runs?: Array<{ status?: string }> };
      if ((data.workflow_runs ?? []).some((w) => w.status && w.status !== 'completed')) {
        return { status: 200, body: { ok: true, dispatched: false, message: 'Обработката вече върви. Новото чака реда си.' } };
      }
    }
  } catch { /* the check is a courtesy: if it fails, dispatch anyway */ }

  // 5. Dispatch.
  try {
    const r = await deps.fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST', headers: { ...gh, 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: REF }),
    });
    if (r.status === 204 || r.status === 200 || r.status === 201) {
      lastDispatchAt = deps.now();
      return { status: 200, body: { ok: true, dispatched: true, message: 'Обработката тръгна.' } };
    }
    if (r.status === 401 || r.status === 403) return fail(502, 'GitHub отказа достъп: провери токена GITHUB_DISPATCH_TOKEN.');
    if (r.status === 404) return fail(502, 'GitHub не намери работния процес montage.yml (или токенът няма достъп до хранилището).');
    if (r.status === 422) return fail(502, 'GitHub отказа заявката: работният процес няма разрешено ръчно пускане.');
    return fail(502, `GitHub върна грешка ${r.status}. Опитай след малко.`);
  } catch {
    return fail(502, 'Не успях да се свържа с GitHub. Опитай след малко.');
  }
}

interface NodeReq { method?: string; headers: Record<string, string | string[] | undefined> }
interface NodeRes {
  status(code: number): NodeRes;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

export default async function handler(req: NodeReq, res: NodeRes): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Позволена е само заявка POST.' });
    return;
  }
  const raw = req.headers.authorization;
  const out = await runDispatch(Array.isArray(raw) ? raw[0] : raw, { fetch: (...a) => fetch(...a), env: process.env as DispatchEnv, now: () => Date.now() });
  if (out.body.retryAfterS) res.setHeader('Retry-After', String(out.body.retryAfterS));
  res.status(out.status).json(out.body);
}
