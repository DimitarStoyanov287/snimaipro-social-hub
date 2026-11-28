import { useEffect, useState } from 'react';
import { api } from '../../data';
import type { CaptionCue } from '../../lib/montage/captions';
import { CaptionRenderer } from '../../lib/montage/captionRender';
import { captionStyleOf } from '../../lib/montage/captionStyles';
import { ensureFonts } from '../../lib/montage/fonts';
import type { CaptionStyleId } from '../../types/db';
import CaptionStylePicker from './CaptionStylePicker';
import { useFonts } from './FontsPanel';

const FALLBACK = ['Искаш да снимаш, но камерата струва колкото кола?', 'Наемаш техника директно от хора, които снимат.', 'Върни я след снимките'];

/** Style picker plus three sample cues over a neutral dark 9:16 box. */
export default function CaptionsPanel({
  jobId, styleId, cues, onChanged, onError,
}: { jobId: string; styleId: CaptionStyleId; cues: CaptionCue[]; onChanged: (s: CaptionStyleId) => void; onError: (m: string) => void }) {
  const fonts = useFonts();
  const style = captionStyleOf(styleId);
  const [urls, setUrls] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fontOk = fonts.state[style.fontFile] === 'present';
  const samples = [0, 1, 2].map((i) => cues[i]?.text ?? FALLBACK[i]);
  const key = samples.join('|');

  useEffect(() => {
    let dead = false;
    const made: string[] = [];
    setProblem(null);
    (async () => {
      try {
        await ensureFonts(style.id);
        const r = new CaptionRenderer(style);
        for (const t of samples) made.push(URL.createObjectURL(await r.render(t)));
        if (!dead) setUrls(made.slice());
      } catch {
        if (!dead) { setUrls([]); setProblem('Качи шрифтовете в панела „Шрифтове“ на страница Монтаж, за да видиш образеца.'); }
      }
    })();
    return () => { dead = true; made.forEach((u) => URL.revokeObjectURL(u)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style.id, key, fontOk]);

  async function change(next: CaptionStyleId) {
    if (next === styleId) return;
    setSaving(true);
    const prev = styleId;
    onChanged(next);
    try { await api.setCaptionStyle(jobId, next); } catch (e) { onChanged(prev); onError((e as Error).message); } finally { setSaving(false); }
  }

  return (
    <section className="panel mb-6 space-y-4" aria-labelledby="captions-title">
      <h2 id="captions-title" className="panel-title">Надписи</h2>
      <CaptionStylePicker value={styleId} onChange={change} disabled={saving} />
      <div>
        <p className="eyebrow mb-2">Образец върху тъмен кадър 9:16</p>
        <div className="grid grid-cols-3 gap-3 sm:max-w-xl" data-testid="caption-preview">
          {samples.map((t, i) => (
            <div key={i} className="relative aspect-[9/16] overflow-hidden rounded-lg border border-cream/10" style={{ background: 'linear-gradient(180deg,#20242c 0%,#14161b 100%)' }}>
              {urls[i] && <img src={urls[i]} alt={`Надпис: ${t}`} className="absolute inset-0 h-full w-full" draggable={false} />}
            </div>
          ))}
        </div>
        {problem && <p className="mt-2 text-xs text-cream-dim" role="status">{problem}</p>}
        {style.animation && !problem && <p className="mt-2 text-xs text-cream-mute">Образецът е статичен. В DaVinci надписът се появява с леко плъзване и избистряне.</p>}
      </div>
    </section>
  );
}
