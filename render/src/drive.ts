// Google Drive download (read only). Credentials: GOOGLE_SERVICE_ACCOUNT_JSON if set, else Application Default
// Credentials (GOOGLE_APPLICATION_CREDENTIALS from the keyless auth step).
import { GoogleAuth } from 'google-auth-library';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { open, stat } from 'node:fs/promises';
import { type Drive, type DriveUploader, RenderError } from './types';

const READ_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];
const WRITE_SCOPES = ['https://www.googleapis.com/auth/drive'];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createAuth(env: NodeJS.ProcessEnv = process.env, scopes: string[] = READ_SCOPES): GoogleAuth {
  const raw = (env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (raw) {
    let credentials: Record<string, unknown>;
    try {
      credentials = JSON.parse(raw);
    } catch {
      throw new RenderError('GOOGLE_SERVICE_ACCOUNT_JSON не е валиден JSON.', 'drive_auth');
    }
    return new GoogleAuth({ credentials, scopes });
  }
  return new GoogleAuth({ scopes });
}

export class GoogleDrive implements Drive {
  private auth: GoogleAuth;
  constructor(auth: GoogleAuth = createAuth()) {
    this.auth = auth;
  }

  async download(fileId: string, dest: string, attempts = 3): Promise<void> {
    await mkdir(dirname(dest), { recursive: true });
    let denied = false;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const client = await this.auth.getClient();
        const res = await client.request<Readable>({
          url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          responseType: 'stream',
          timeout: 120_000,
        });
        await pipeline(res.data, createWriteStream(dest));
        return;
      } catch (e) {
        await rm(dest, { force: true });
        const status = (e as { response?: { status?: number }; status?: number }).response?.status ?? (e as { status?: number }).status;
        if (status === 403 || status === 404) { denied = true; break; }
        await sleep(2000 * (attempt + 1));
      }
    }
    if (denied) throw new RenderError('Нямам достъп до клип в Google Drive. Провери дали папката още е споделена със service account-а.', 'drive_denied');
    throw new RenderError('Неуспешно изтегляне на клип от Google Drive. Опитай пак.', 'drive_download');
  }
}

// ---------- upload (resumable) ----------

const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
/** Chunks of a resumable upload must be a multiple of 256 KiB. */
export const UPLOAD_CHUNK = 16 * 1024 * 1024;
export const MIME_MP4 = 'video/mp4';

/** The request that opens a resumable session for a file inside a (shared drive) folder. */
export function buildSessionRequest(name: string, folderId: string, size: number, token: string): { url: string; init: RequestInit } {
  return {
    url: `${UPLOAD_URL}?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent('id,webViewLink,size')}`,
    init: {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': MIME_MP4,
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify({ name, parents: [folderId], mimeType: MIME_MP4 }),
    },
  };
}

/** `Content-Range` of a chunk [start, end) of a file of `total` bytes. */
export const contentRange = (start: number, end: number, total: number): string => `bytes ${start}-${end - 1}/${total}`;

/** Next offset from the `Range: bytes=0-N` header of a 308 answer (nothing received yet = 0). */
export function nextOffset(range: string | null): number {
  const m = /bytes=0-(\d+)/.exec(range ?? '');
  return m ? Number(m[1]) + 1 : 0;
}

export interface UploaderOptions {
  getToken: () => Promise<string>;
  fetchFn?: typeof fetch;
  chunkSize?: number;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
}

export class GoogleDriveUploader implements DriveUploader {
  private fetchFn: typeof fetch;
  private chunk: number;
  private sleep: (ms: number) => Promise<void>;
  private attempts: number;

  constructor(private o: UploaderOptions) {
    this.fetchFn = o.fetchFn ?? fetch;
    this.chunk = o.chunkSize ?? UPLOAD_CHUNK;
    this.sleep = o.sleep ?? sleep;
    this.attempts = o.attempts ?? 5;
  }

  /** Uses the service account (scope drive) from the environment. */
  static fromEnvironment(env: NodeJS.ProcessEnv = process.env): GoogleDriveUploader {
    const auth = createAuth(env, WRITE_SCOPES);
    return new GoogleDriveUploader({ getToken: async () => {
      const t = await auth.getAccessToken();
      if (!t) throw new RenderError('Няма достъп до Google Drive. Провери service account-а.', 'drive_auth');
      return t;
    } });
  }

  private denied(): RenderError {
    return new RenderError('Нямам право да записвам в папката за готовите видеа. Service account-ът трябва да е Content manager в споделеното устройство.', 'drive_denied');
  }

  private async openSession(name: string, folderId: string, size: number): Promise<string> {
    for (let attempt = 0; attempt < this.attempts; attempt++) {
      try {
        const req = buildSessionRequest(name, folderId, size, await this.o.getToken());
        const res = await this.fetchFn(req.url, req.init);
        if (res.ok) {
          const loc = res.headers.get('location');
          if (loc) return loc;
        } else if (res.status === 401 || res.status === 403 || res.status === 404) {
          throw this.denied();
        }
      } catch (e) {
        if (e instanceof RenderError) throw e;
      }
      await this.sleep(1000 * 2 ** attempt);
    }
    throw new RenderError('Качването в Google Drive не започна. Опитай пак след малко.', 'drive_session');
  }

  private parseDone(text: string, size: number): { id: string; webViewLink: string | null; size: number } {
    let j: { id?: string; webViewLink?: string; size?: string };
    try { j = JSON.parse(text); } catch { j = {}; }
    if (!j.id) throw new RenderError('Google Drive не върна файла след качването.', 'drive_noid');
    return { id: j.id, webViewLink: j.webViewLink ?? null, size: Number(j.size) || size };
  }

  async upload(localFile: string, name: string, folderId: string, onProgress?: (sent: number, total: number) => void) {
    const size = (await stat(localFile)).size;
    if (size <= 0) throw new RenderError('Готовият файл е празен.', 'empty_output');
    const session = await this.openSession(name, folderId, size);
    const fh = await open(localFile, 'r');
    try {
      let offset = 0;
      let failures = 0;
      while (offset < size) {
        const end = Math.min(size, offset + this.chunk);
        const buf = Buffer.alloc(end - offset);
        await fh.read(buf, 0, buf.length, offset);
        let res: Response | null = null;
        try {
          res = await this.fetchFn(session, {
            method: 'PUT',
            headers: { 'Content-Length': String(buf.length), 'Content-Range': contentRange(offset, end, size) },
            body: buf,
          });
        } catch { res = null; }
        if (res && (res.status === 200 || res.status === 201)) {
          onProgress?.(size, size);
          return this.parseDone(await res.text(), size);
        }
        if (res && res.status === 308) {
          failures = 0;
          offset = nextOffset(res.headers.get('range'));
          onProgress?.(offset, size);
          continue;
        }
        if (res && (res.status === 401 || res.status === 403)) throw this.denied();
        if (res && res.status === 404) throw new RenderError('Качването в Google Drive изтече. Опитай пак.', 'drive_session_gone');
        // network error or 5xx: ask how much arrived, then go on from there
        if (++failures >= this.attempts) throw new RenderError('Качването в Google Drive не успя. Опитай пак след малко.', 'drive_upload');
        await this.sleep(1000 * 2 ** failures);
        try {
          const st = await this.fetchFn(session, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` } });
          if (st.status === 200 || st.status === 201) { onProgress?.(size, size); return this.parseDone(await st.text(), size); }
          if (st.status === 308) offset = nextOffset(st.headers.get('range'));
        } catch { /* try the chunk again */ }
      }
      throw new RenderError('Качването в Google Drive не завърши.', 'drive_incomplete');
    } finally {
      await fh.close();
    }
  }
}

