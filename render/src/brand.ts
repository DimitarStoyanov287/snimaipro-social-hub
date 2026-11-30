// Brand assets (LUTs, sfx) from the table brand_assets and the private bucket brand-assets. Each file is downloaded once per run.
import { mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { AssetStorage, BrandAssetRow, Store } from './types';

export interface BrandInfo {
  sfxNames: string[];
  lutNames: string[];
  defaultLut: string | null;
}

export class BrandAssets {
  private rows: BrandAssetRow[] | null = null;
  private files = new Map<string, string>(); // storage_path -> local file
  private n = 0;
  downloads = 0;

  constructor(private store: Pick<Store, 'brandAssets'>, private storage: AssetStorage, private dir: string, private log: (m: string) => void = () => {}) {}

  /** Names known in the table. Fail soft: no table (migration 0006 missing) or no rows means no assets. */
  async load(): Promise<BrandInfo> {
    if (!this.rows) {
      try { this.rows = await this.store.brandAssets(); } catch { this.rows = []; this.log('brand assets: table not readable, continuing without'); }
    }
    const luts = this.rows.filter((r) => r.kind === 'lut');
    return {
      sfxNames: this.rows.filter((r) => r.kind === 'sfx').map((r) => r.name),
      lutNames: luts.map((r) => r.name),
      defaultLut: luts.find((r) => r.is_default)?.name ?? null,
    };
  }

  private async fetch(row: BrandAssetRow, prefix: string): Promise<string | null> {
    const have = this.files.get(row.storage_path);
    if (have) return have;
    await mkdir(this.dir, { recursive: true });
    const ext = row.kind === 'lut' ? '.cube' : /^\.[a-z0-9]{1,5}$/i.test(extname(row.storage_path)) ? extname(row.storage_path).toLowerCase() : '';
    const file = join(this.dir, `${prefix}_${++this.n}${ext}`);
    try {
      await this.storage.download(row.storage_path, file);
    } catch {
      this.log(`brand asset ${prefix} could not be downloaded`);
      return null;
    }
    this.downloads++;
    this.files.set(row.storage_path, file);
    return file;
  }

  /** Local .cube of the named LUT (case insensitive); null if there is none. */
  async lutFile(name: string | null): Promise<string | null> {
    if (!name) return null;
    await this.load();
    const row = this.rows?.find((r) => r.kind === 'lut' && r.name.toLowerCase() === name.toLowerCase());
    if (!row) { this.log('lut not found in brand assets, rendering without'); return null; }
    return this.fetch(row, 'lut');
  }

  /** Local files by lower case name for the sfx names that exist. */
  async sfxFiles(names: string[]): Promise<Map<string, string>> {
    await this.load();
    const out = new Map<string, string>();
    for (const name of names) {
      const row = this.rows?.find((r) => r.kind === 'sfx' && r.name.toLowerCase() === name.toLowerCase());
      if (!row) continue;
      const f = await this.fetch(row, 'sfx');
      if (f) out.set(name.toLowerCase(), f);
    }
    return out;
  }
}
