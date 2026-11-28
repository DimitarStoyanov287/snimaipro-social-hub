// Licensed brand fonts: never in the repo. Real mode keeps them in the private Supabase bucket `brand-fonts`;
// demo mode keeps what the user picks in memory for the session.
import { DEMO_MODE, supabase } from '../supabase';
import type { CaptionStyleId } from '../../types/db';
import { CAPTION_STYLES } from './captionStyles';

export const FONT_BUCKET = 'brand-fonts';
export const FONT_ACCEPT = '.otf,.ttf,.woff,.woff2';

export interface BrandFont {
  file: string;
  family: string;
  label: string;
  weight: string;
  style: 'normal' | 'italic';
  /** Caption styles that need this font. */
  styles: CaptionStyleId[];
}

export const BRAND_FONTS: BrandFont[] = [
  { file: 'HelveticaNeueHeavy.otf', family: 'SnimaiHeavy', label: 'Helvetica Neue Heavy', weight: '800', style: 'normal', styles: ['A'] },
  { file: 'HelveticaNeueMediumItalic.otf', family: 'SnimaiMediumItalic', label: 'Helvetica Neue Medium Italic', weight: '500', style: 'italic', styles: ['B'] },
];

export const fontForStyle = (id: CaptionStyleId): BrandFont =>
  BRAND_FONTS.find((f) => f.file === CAPTION_STYLES[id].fontFile) as BrandFont;

export type FontState = 'unknown' | 'checking' | 'present' | 'missing' | 'error';

export interface FontsSnapshot {
  /** Per file name. */
  state: Record<string, FontState>;
  error: string | null;
  /** Bumps whenever a font becomes (un)available, so renders can be redone. */
  version: number;
}

const demoFiles = new Map<string, ArrayBuffer>();
const loaded = new Map<string, Promise<void>>();
let snap: FontsSnapshot = { state: Object.fromEntries(BRAND_FONTS.map((f) => [f.file, 'unknown' as FontState])), error: null, version: 0 };
const listeners = new Set<() => void>();

function set(patch: { file?: [string, FontState]; error?: string | null }) {
  const state = { ...snap.state };
  if (patch.file) state[patch.file[0]] = patch.file[1];
  snap = { state, error: patch.error === undefined ? snap.error : patch.error, version: snap.version + 1 };
  listeners.forEach((l) => l());
}

export const subscribeFonts = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const getFontsSnapshot = (): FontsSnapshot => snap;

/** Ask the bucket (or memory in demo mode) which fonts are there. */
export async function refreshFonts(): Promise<void> {
  if (DEMO_MODE || !supabase) {
    for (const f of BRAND_FONTS) set({ file: [f.file, demoFiles.has(f.file) ? 'present' : 'missing'] });
    return;
  }
  for (const f of BRAND_FONTS) if (snap.state[f.file] === 'unknown') set({ file: [f.file, 'checking'] });
  const res = await supabase.storage.from(FONT_BUCKET).list('', { limit: 100 });
  if (res.error) {
    set({ error: `Шрифтовете не се прочетоха: ${res.error.message}` });
    for (const f of BRAND_FONTS) set({ file: [f.file, 'error'] });
    return;
  }
  const names = new Set((res.data ?? []).map((o) => o.name));
  set({ error: null });
  for (const f of BRAND_FONTS) set({ file: [f.file, names.has(f.file) ? 'present' : 'missing'] });
}

/** Put a font file into the bucket (or memory in demo mode). It is stored under the exact name the app expects. */
export async function uploadFont(font: BrandFont, data: File | ArrayBuffer): Promise<void> {
  const buf = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
  if (buf.byteLength < 1000) throw new Error('Файлът е твърде малък, за да е шрифт.');
  if (DEMO_MODE || !supabase) {
    demoFiles.set(font.file, buf);
  } else {
    const res = await supabase.storage.from(FONT_BUCKET).upload(font.file, buf, { upsert: true, contentType: 'font/otf' });
    if (res.error) throw new Error(`Качването не успя: ${res.error.message}`);
  }
  loaded.delete(font.file); // a replaced file must be registered again
  set({ file: [font.file, 'present'], error: null });
}

async function fetchFontBytes(font: BrandFont): Promise<ArrayBuffer> {
  if (DEMO_MODE || !supabase) {
    const b = demoFiles.get(font.file);
    if (!b) throw new Error('missing');
    return b;
  }
  const signed = await supabase.storage.from(FONT_BUCKET).createSignedUrl(font.file, 600);
  if (signed.error || !signed.data) throw new Error('missing');
  const r = await fetch(signed.data.signedUrl);
  if (!r.ok) throw new Error('missing');
  return r.arrayBuffer();
}

/** Register one font with the browser (cached for the session). Rejects with Error('missing') if it is not uploaded. */
export function loadFont(font: BrandFont): Promise<void> {
  let p = loaded.get(font.file);
  if (!p) {
    p = (async () => {
      const bytes = await fetchFontBytes(font);
      const face = new FontFace(font.family, bytes, { weight: font.weight, style: font.style });
      await face.load();
      document.fonts.add(face);
    })();
    p.catch(() => loaded.delete(font.file));
    loaded.set(font.file, p);
  }
  return p;
}

export class FontsMissingError extends Error {
  constructor(readonly missing: BrandFont[]) {
    super(`Липсват шрифтове: ${missing.map((m) => m.label).join(', ')}.`);
  }
}

/** Load every font the style needs. Throws FontsMissingError listing the ones that are not uploaded. */
export async function ensureFonts(styleId: CaptionStyleId): Promise<void> {
  const font = fontForStyle(styleId);
  try {
    await loadFont(font);
    if (snap.state[font.file] !== 'present') set({ file: [font.file, 'present'] });
  } catch {
    set({ file: [font.file, 'missing'] });
    throw new FontsMissingError([font]);
  }
}
