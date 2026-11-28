// Brand fonts for the canvas: downloaded from the private bucket with the service role, registered under the family
// names the shared renderer expects (SnimaiHeavy, SnimaiMediumItalic). Never written anywhere but the temp dir.
import { GlobalFonts } from '@napi-rs/canvas';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BRAND_FONTS } from './brandFonts';
import { FONT_BUCKET } from './db';
import { CAPTION_STYLES } from '../../web/src/lib/montage/captionStyles';
import { type CaptionStyleId, type FontProvider, RenderError } from './types';

export const fontFileFor = (style: CaptionStyleId): { file: string; family: string } => {
  const f = BRAND_FONTS.find((b) => b.file === CAPTION_STYLES[style].fontFile);
  if (!f) throw new Error(`no brand font for style ${style}`);
  return f;
};

const missingMsg = (file: string) =>
  `Липсва шрифтът ${file}. Качи го в Монтаж > Шрифтове и рендерирай пак.`;

/** Registers fonts once per process; the bytes come from `load(file)`, which returns null when the font is not there. */
export class CanvasFonts implements FontProvider {
  private done = new Set<string>();
  constructor(private load: (file: string) => Promise<Uint8Array | null>) {}

  async ensure(style: CaptionStyleId): Promise<void> {
    const { file, family } = fontFileFor(style);
    if (this.done.has(file)) return;
    const bytes = await this.load(file);
    if (!bytes || bytes.byteLength < 1000) throw new RenderError(missingMsg(file), 'font_missing');
    const key = GlobalFonts.register(Buffer.from(bytes), family);
    if (!key) throw new RenderError(`Шрифтът ${file} не може да се зареди. Качи го отново.`, 'font_bad');
    this.done.add(file);
  }
}

export function bucketFonts(sb: SupabaseClient): CanvasFonts {
  return new CanvasFonts(async (file) => {
    const r = await sb.storage.from(FONT_BUCKET).download(file);
    if (r.error || !r.data) return null;
    return new Uint8Array(await r.data.arrayBuffer());
  });
}

/** Local folder with the same file names (tests and the end to end run). */
export function directoryFonts(dir: string): CanvasFonts {
  return new CanvasFonts(async (file) => {
    try {
      return new Uint8Array(await readFile(join(dir, file)));
    } catch {
      return null;
    }
  });
}
