export type DriveParse = { ok: true; id: string } | { ok: false; error: string };

const ID_RE = /^[A-Za-z0-9_-]{10,}$/;

/** Accepts .../folders/<id>, ...?id=<id> or a raw folder id. */
export function parseDriveFolder(input: string): DriveParse {
  const s = input.trim();
  if (!s) return { ok: false, error: 'Постави линк към папката в Google Drive.' };
  if (ID_RE.test(s)) return { ok: true, id: s };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return { ok: false, error: 'Това не прилича на линк към Google Drive.' };
  }
  if (!/(^|\.)google\.com$/i.test(url.hostname)) return { ok: false, error: 'Линкът трябва да е от Google Drive (drive.google.com).' };
  if (/\/file\/d\//.test(url.pathname)) return { ok: false, error: 'Това е линк към файл. Постави линк към папката с клиповете.' };
  const m = url.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/);
  const id = m?.[1] ?? url.searchParams.get('id');
  if (id && ID_RE.test(id)) return { ok: true, id };
  return { ok: false, error: 'Не намирам папка в линка. Трябва да изглежда като drive.google.com/drive/folders/...' };
}
