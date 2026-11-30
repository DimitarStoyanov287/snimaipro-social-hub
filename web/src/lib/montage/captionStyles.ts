import type { CaptionStyleId } from '../../types/db';

/** Frame all caption sizes are given for. */
export const FRAME_W = 1080;
export const FRAME_H = 1920;

export interface CaptionAnimation {
  /** Entry animation length in seconds. */
  duration: number;
  /** Slide distance in px (text moves up into place). */
  slidePx: number;
  /** Opacity goes 0 to 1 over this many frames. */
  fadeFrames: number;
  /** Blur at the start, px. Clears per character, left to right. */
  blurPx: number;
  /** Share of the animation over which the per character start is spread. */
  stagger: number;
}

export interface CaptionStyle {
  id: CaptionStyleId;
  label: string;
  hint: string;
  /** Registered FontFace family and the bucket file that provides it. */
  fontFamily: string;
  fontFile: string;
  fontWeight: number;
  fontItalic: boolean;
  size: number;
  /** Letter spacing in em. */
  tracking: number;
  /** Same colour stroke in px (weight match), 0 = none. */
  strokePx: number;
  color: string;
  shadow: { color: string; blur: number } | null;
  /** Vertical centre of the text block in px of the 1080x1920 frame. */
  centerY: number;
  maxWidth: number;
  lineHeight: number;
  maxLines: number;
  chunk: {
    maxWords: number;
    /** Never exceeded, even to avoid an orphan word. */
    hardMaxWords: number;
    /** Soft limit on characters of the whole cue (for A: also enforced by the 2 line estimate). */
    maxChars: number;
    /** Characters per line used to estimate wrapping before the font is known. */
    lineChars: number;
    minWords: number;
    /** Pause between words (s) that ends a cue. */
    pause: number;
    /** A comma ends a cue once it has this many words. */
    commaMinWords: number;
    /** A pause only ends a cue once it has this many words. */
    pauseMinWords: number;
  };
  /** Seconds added to first word start / last word end. */
  inOffset: number;
  outOffset: number;
  minDuration: number;
  /** Gaps shorter than this (s) between cues close by extending the previous cue. */
  gapFill: number;
  animation: CaptionAnimation | null;
}

export const CAPTION_STYLES: Record<CaptionStyleId, CaptionStyle> = {
  A: {
    id: 'A',
    label: 'Диалог',
    hint: 'Дебел шрифт, до 2 реда, мека сянка. За разговор и интервю.',
    fontFamily: 'SnimaiHeavy',
    fontFile: 'HelveticaNeueHeavy.otf',
    fontWeight: 800,
    fontItalic: false,
    size: 58,
    tracking: -0.01,
    strokePx: 0,
    color: '#F0C808',
    shadow: { color: 'rgba(0,0,0,0.62)', blur: 22 },
    centerY: 1503,
    maxWidth: 900,
    lineHeight: 1.18,
    maxLines: 2,
    chunk: { maxWords: 9, hardMaxWords: 9, maxChars: 56, lineChars: 28, minWords: 1, pause: 0.4, commaMinWords: 5, pauseMinWords: 3 },
    inOffset: 0.2,
    outOffset: 0.15,
    minDuration: 0.7,
    gapFill: 0.25,
    animation: null,
  },
  B: {
    id: 'B',
    label: 'Влог',
    hint: 'Курсив, кратки фрази по 2 до 4 думи, плавно появяване.',
    fontFamily: 'SnimaiMediumItalic',
    fontFile: 'HelveticaNeueMediumItalic.otf',
    fontWeight: 500,
    fontItalic: true,
    size: 55,
    tracking: -0.024,
    strokePx: 0.9,
    color: '#F0C808',
    shadow: null,
    centerY: 1280,
    maxWidth: 960,
    lineHeight: 1.15,
    maxLines: 1,
    chunk: { maxWords: 4, hardMaxWords: 6, maxChars: 24, lineChars: 60, minWords: 2, pause: 0.3, commaMinWords: 2, pauseMinWords: 2 },
    inOffset: 0.15,
    outOffset: 0.04,
    minDuration: 0.3,
    gapFill: 0.2,
    animation: { duration: 0.24, slidePx: 12, fadeFrames: 2, blurPx: 10, stagger: 0.4 },
  },
};

export const CAPTION_STYLE_LIST: CaptionStyle[] = [CAPTION_STYLES.A, CAPTION_STYLES.B];

export const captionStyleOf = (id: CaptionStyleId | null | undefined): CaptionStyle => CAPTION_STYLES[id === 'B' ? 'B' : 'A'];

/** CSS font shorthand for canvas at a given size. */
export const fontCss = (s: CaptionStyle, size: number): string =>
  `${s.fontItalic ? 'italic ' : ''}${s.fontWeight} ${size}px ${s.fontFamily}`;

/** Vertical centre of `[текст: ...]` overlays: 30% of the frame height. */
export const TEXT_OVERLAY_CENTER_Y = 576;

/** The style used for `[текст]` overlays: same font and colour, block centred at 30% height, up to 2 lines, no animation. */
export const textOverlayStyle = (s: CaptionStyle): CaptionStyle => ({
  ...s, centerY: TEXT_OVERLAY_CENTER_Y, maxLines: 2, maxWidth: Math.min(s.maxWidth, 900), animation: null,
});
