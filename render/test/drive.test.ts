import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSessionRequest, contentRange, GoogleDriveUploader, nextOffset } from '../src/drive';
import { RenderError } from '../src/types';

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'drv-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

interface Call { url: string; method: string; headers: Record<string, string>; body?: unknown }
function mockFetch(answers: Array<(c: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: String(init.method ?? 'GET'), headers: (init.headers ?? {}) as Record<string, string>, body: init.body };
    calls.push(c);
    const a = answers.shift();
    if (!a) throw new Error('unexpected call');
    return a(c);
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const SESSION = 'https://upload.example/session/abc';
const opened = () => new Response('', { status: 200, headers: { location: SESSION } });
const incomplete = (last: number) => new Response('', { status: 308, headers: { range: `bytes=0-${last}` } });
const done = (size: number) => new Response(JSON.stringify({ id: 'FILE1', webViewLink: 'https://drive.google.com/file/d/FILE1/view', size: String(size) }), { status: 200 });
const uploader = (fn: typeof fetch, chunk = 256 * 1024) => new GoogleDriveUploader({ getToken: async () => 'TOK', fetchFn: fn, chunkSize: chunk, sleep: async () => {}, attempts: 3 });

describe('buildSessionRequest', () => {
  it('opens a resumable session in the folder with supportsAllDrives and the file size', () => {
    const r = buildSessionRequest('2026-11-30 Тест Основен.mp4', 'FOLDER', 12345, 'T');
    expect(r.url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id%2CwebViewLink%2Csize');
    expect(r.init.method).toBe('POST');
    const h = r.init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer T');
    expect(h['X-Upload-Content-Type']).toBe('video/mp4');
    expect(h['X-Upload-Content-Length']).toBe('12345');
    expect(JSON.parse(r.init.body as string)).toEqual({ name: '2026-11-30 Тест Основен.mp4', parents: ['FOLDER'], mimeType: 'video/mp4' });
  });
  it('content range and resume offset', () => {
    expect(contentRange(0, 262144, 1000000)).toBe('bytes 0-262143/1000000');
    expect(nextOffset('bytes=0-262143')).toBe(262144);
    expect(nextOffset(null)).toBe(0);
  });
});

describe('GoogleDriveUploader', () => {
  const chunk = 256 * 1024;
  it('uploads in chunks with Content-Range and returns id, link and size', async () => {
    const size = chunk * 2 + 1000;
    const file = join(dir, 'o.mp4');
    await writeFile(file, Buffer.alloc(size, 7));
    const m = mockFetch([() => opened(), () => incomplete(chunk - 1), () => incomplete(2 * chunk - 1), () => done(size)]);
    const seen: number[] = [];
    const res = await uploader(m.fn, chunk).upload(file, 'n.mp4', 'FOLDER', (s) => seen.push(s));
    expect(res).toEqual({ id: 'FILE1', webViewLink: 'https://drive.google.com/file/d/FILE1/view', size });
    expect(m.calls.map((c) => c.method)).toEqual(['POST', 'PUT', 'PUT', 'PUT']);
    expect(m.calls[1].url).toBe(SESSION);
    expect(m.calls[1].headers['Content-Range']).toBe(`bytes 0-${chunk - 1}/${size}`);
    expect(m.calls[2].headers['Content-Range']).toBe(`bytes ${chunk}-${2 * chunk - 1}/${size}`);
    expect(m.calls[3].headers['Content-Range']).toBe(`bytes ${2 * chunk}-${size - 1}/${size}`);
    expect((m.calls[3].body as Buffer).length).toBe(1000);
    expect(seen[seen.length - 1]).toBe(size);
  });

  it('small file goes in one request', async () => {
    const file = join(dir, 's.mp4');
    await writeFile(file, Buffer.alloc(5000, 1));
    const m = mockFetch([() => opened(), () => done(5000)]);
    expect((await uploader(m.fn).upload(file, 'n.mp4', 'F')).id).toBe('FILE1');
    expect(m.calls[1].headers['Content-Range']).toBe('bytes 0-4999/5000');
  });

  it('after a 5xx it asks the session how much arrived and resumes from there', async () => {
    const size = chunk * 2;
    const file = join(dir, 'r.mp4');
    await writeFile(file, Buffer.alloc(size, 2));
    const m = mockFetch([
      () => opened(),
      () => new Response('', { status: 503 }),
      (c) => { expect(c.headers['Content-Range']).toBe(`bytes */${size}`); return incomplete(chunk - 1); },
      (c) => { expect(c.headers['Content-Range']).toBe(`bytes ${chunk}-${size - 1}/${size}`); return done(size); },
    ]);
    // the first chunk failed with 503, the status query says it did arrive; chunk 2 completes
    const res = await uploader(m.fn, chunk).upload(file, 'n.mp4', 'F');
    expect(res.id).toBe('FILE1');
  });

  it('retries a network error and gives up with a Bulgarian message after the attempts', async () => {
    const file = join(dir, 'f.mp4');
    await writeFile(file, Buffer.alloc(1000, 2));
    const boom = () => { throw new Error('network'); };
    const m = mockFetch([() => opened(), boom, boom, boom, boom, boom, boom, boom]);
    await expect(uploader(m.fn).upload(file, 'n.mp4', 'F')).rejects.toMatchObject({ code: 'drive_upload' });
  });

  it('403 or 404 on the session request means no access to the folder', async () => {
    const file = join(dir, 'd.mp4');
    await writeFile(file, Buffer.alloc(100, 2));
    for (const status of [403, 404]) {
      const m = mockFetch([() => new Response('', { status })]);
      const e = await uploader(m.fn).upload(file, 'n.mp4', 'F').catch((x) => x);
      expect(e).toBeInstanceOf(RenderError);
      expect((e as RenderError).code).toBe('drive_denied');
    }
  });

  it('an empty file is refused before any request', async () => {
    const file = join(dir, 'e.mp4');
    await writeFile(file, '');
    const m = mockFetch([]);
    await expect(uploader(m.fn).upload(file, 'n', 'F')).rejects.toMatchObject({ code: 'empty_output' });
    expect(m.calls).toHaveLength(0);
  });

  it('an answer without a file id is an error', async () => {
    const file = join(dir, 'x.mp4');
    await writeFile(file, Buffer.alloc(100, 2));
    const m = mockFetch([() => opened(), () => new Response('{}', { status: 200 })]);
    await expect(uploader(m.fn).upload(file, 'n', 'F')).rejects.toMatchObject({ code: 'drive_noid' });
  });
});
