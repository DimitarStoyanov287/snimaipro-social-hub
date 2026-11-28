// Google Drive download (read only). Credentials: GOOGLE_SERVICE_ACCOUNT_JSON if set, else Application Default
// Credentials (GOOGLE_APPLICATION_CREDENTIALS from the keyless auth step).
import { GoogleAuth } from 'google-auth-library';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type Drive, RenderError } from './types';

const SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createAuth(env: NodeJS.ProcessEnv = process.env): GoogleAuth {
  const raw = (env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (raw) {
    let credentials: Record<string, unknown>;
    try {
      credentials = JSON.parse(raw);
    } catch {
      throw new RenderError('GOOGLE_SERVICE_ACCOUNT_JSON не е валиден JSON.', 'drive_auth');
    }
    return new GoogleAuth({ credentials, scopes: SCOPES });
  }
  return new GoogleAuth({ scopes: SCOPES });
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
