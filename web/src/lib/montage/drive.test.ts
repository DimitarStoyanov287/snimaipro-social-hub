import { describe, expect, it } from 'vitest';
import { parseDriveFolder } from './drive';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';

describe('parseDriveFolder', () => {
  it('parses folder links', () => {
    expect(parseDriveFolder(`https://drive.google.com/drive/folders/${ID}?usp=sharing`)).toEqual({ ok: true, id: ID });
    expect(parseDriveFolder(`https://drive.google.com/drive/u/0/folders/${ID}`)).toEqual({ ok: true, id: ID });
    expect(parseDriveFolder(`drive.google.com/drive/folders/${ID}`)).toEqual({ ok: true, id: ID });
  });
  it('parses ?id= and raw ids', () => {
    expect(parseDriveFolder(`https://drive.google.com/open?id=${ID}`)).toEqual({ ok: true, id: ID });
    expect(parseDriveFolder(`  ${ID} `)).toEqual({ ok: true, id: ID });
  });
  it('rejects bad input with a message', () => {
    for (const bad of ['', 'abc', 'https://example.com/folders/' + ID, `https://drive.google.com/file/d/${ID}/view`, 'https://drive.google.com/']) {
      const r = parseDriveFolder(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(5);
    }
  });
});
