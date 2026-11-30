import { describe, expect, it } from 'vitest';
import { isHdrTransfer, parseProbe, sourceCrop } from '../src/ffmpeg';

describe('sourceCrop', () => {
  it('16:9 into 9:16: the middle strip of the source', () => {
    expect(sourceCrop(1920, 1080, 1080, 1920)).toEqual({ cropW: 608, cropH: 1080, cropX: 656, cropY: 0 });
    expect(sourceCrop(1920, 1080, 540, 960)).toEqual({ cropW: 608, cropH: 1080, cropX: 656, cropY: 0 });
  });
  it('9:16 source is taken whole', () => {
    expect(sourceCrop(1080, 1920, 1080, 1920)).toEqual({ cropW: 1080, cropH: 1920, cropX: 0, cropY: 0 });
    expect(sourceCrop(2160, 3840, 540, 960)).toEqual({ cropW: 2160, cropH: 3840, cropX: 0, cropY: 0 });
  });
  it('4K 16:9', () => {
    const c = sourceCrop(3840, 2160, 1080, 1920);
    expect(c.cropH).toBe(2160);
    expect(c.cropW).toBe(1214);
    expect(c.cropX).toBe(1312);
  });
  it('taller than 9:16 is cropped in height', () => {
    const c = sourceCrop(1080, 2400, 1080, 1920);
    expect(c.cropW).toBe(1080);
    expect(c.cropH).toBe(1920);
    expect(c.cropY).toBe(240);
  });
  it('always even, inside the source and with the aspect of the frame (within a pixel)', () => {
    for (const [w, h] of [[1440, 1080], [1080, 1080], [720, 1280], [4096, 2160], [1921, 1081], [1280, 720]]) {
      for (const [ow, oh] of [[540, 960], [1080, 1920]]) {
        const c = sourceCrop(w, h, ow, oh);
        for (const x of [c.cropW, c.cropH, c.cropX, c.cropY]) expect(x % 2).toBe(0);
        expect(c.cropX + c.cropW).toBeLessThanOrEqual(w);
        expect(c.cropY + c.cropH).toBeLessThanOrEqual(h);
        expect(Math.abs(c.cropW / c.cropH - ow / oh)).toBeLessThan(0.005);
      }
    }
  });
});

describe('parseProbe', () => {
  it('swaps width and height for rotated phone clips and detects audio', () => {
    const r = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }, { codec_type: 'audio' }], format: { duration: '3.5' } }));
    expect(r).toMatchObject({ width: 1080, height: 1920, hasAudio: true, durationS: 3.5, hdr: false });
  });
  it('no audio stream', () => {
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 10, height: 20 }] })).hasAudio).toBe(false);
  });
  it('no video throws', () => {
    expect(() => parseProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }] }))).toThrow();
  });
  it('reads the frame rate as a rational', () => {
    const r = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 10, height: 20, avg_frame_rate: '30000/1001' }] }));
    expect(r.fps).toBeCloseTo(29.97, 2);
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 10, height: 20, avg_frame_rate: '0/0', r_frame_rate: '25/1' }] })).fps).toBe(25);
  });
});

describe('HDR detection', () => {
  it('HLG and PQ are HDR, everything else is not', () => {
    expect(isHdrTransfer('arib-std-b67')).toBe(true);
    expect(isHdrTransfer('smpte2084')).toBe(true);
    for (const t of ['bt709', 'smpte170m', 'unknown', '', null, undefined]) expect(isHdrTransfer(t)).toBe(false);
  });
  it('parseProbe flags an HLG stream', () => {
    const hlg = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, color_transfer: 'arib-std-b67', pix_fmt: 'yuv420p10le' }] }));
    expect(hlg).toMatchObject({ hdr: true, colorTransfer: 'arib-std-b67' });
    const sdr = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, color_transfer: 'bt709' }] }));
    expect(sdr.hdr).toBe(false);
  });
});
