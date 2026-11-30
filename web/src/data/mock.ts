import type {
  BrandAsset, EditJob,
  EditVariant,
  AccountDaily, AccountSnapshot, HookType, IngestRun, PlannedPost, PostLatest, PostMetric, PostOverview, PostResult,
  PostTagPatch, Topic,
} from '../types/db';
import { addDays, sofiaToIso, sofiaYmd } from '../lib/dates';
import { planFormatOfPost } from '../lib/planner';
import type { DataApi, PostDetail } from './types';
import { buildAssetSeed, buildMontageSeed, DEMO_SCRIPT } from './mockMontage';

// ---------- deterministic PRNG so demo data is stable between reloads ----------
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20260612);
const between = (a: number, b: number) => a + (b - a) * rnd();
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
function weighted<T>(items: Array<[T, number]>): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of items) { r -= w; if (r <= 0) return v; }
  return items[items.length - 1][0];
}
const gauss = () => {
  let u = 0, v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

const DAY = 86400000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---------- caption templates (Bulgarian, no em dashes) ----------
const GEAR = [
  'Sony FX3', 'Canon R5', 'Sony A7 IV', 'Blackmagic Pocket 6K', 'Sigma 24-70 f/2.8', 'Sigma 35mm f/1.4',
  'DJI RS 3 Pro', 'Aputure 300d', 'Godox комплект светлини', 'Sennheiser микрофон', 'Atomos монитор', 'Tilta рамка',
];

interface Tpl { topic: Topic; hook: HookType; text: string }
const TPLS: Tpl[] = [
  { topic: 'gear_spotlight', hook: 'price_compare', text: 'Купуваш {gear} за един проект или го наемаш? Наемът за ден излиза под 3% от цената на покупката. Сметката е лесна, а техниката е в ръцете ти още утре. Резервирай в snimai.pro.\n\n#snimaipro #наемнатехника #видеопродукция' },
  { topic: 'gear_spotlight', hook: 'question', text: 'Какво би снимал с {gear}? Тази седмица е свободна при наш партньор в София. Кажи в коментар за какъв проект ти трябва.\n\n#snimaipro #камера #филмовпроизводство' },
  { topic: 'gear_spotlight', hook: 'list', text: '3 причини да наемеш {gear} вместо да я купуваш:\n1. Плащаш само за дните на снимките\n2. Тестваш преди да инвестираш\n3. Винаги последният модел\n\n#snimaipro #наем #фотография' },
  { topic: 'gear_spotlight', hook: 'announcement', text: 'Нова техника в платформата: {gear}. Вече може да се наеме директно от собственика, с ясна цена и календар на заетост.\n\n#snimaipro #новоуплатформата #наемнатехника' },
  { topic: 'tips', hook: 'list', text: '5 неща, които да провериш при получаване на наета камера: батерии, карти, сензор, обектив, кабели. Запази си списъка за следващата снимачна.\n\n#snimaipro #съвети #видеограф' },
  { topic: 'tips', hook: 'question', text: 'Знаеш ли как да изчислиш колко карта ти трябва за един снимачен ден? Ето бърза формула, която ползваме всички в екипа. Запази за по-късно.\n\n#snimaipro #съвети #филмоваколегия' },
  { topic: 'tips', hook: 'relatable', text: 'Когато клиентът каже "само един кадър" и после искаш три обектива, два статива и дрон. Позната ли ти е ситуацията? Планирай техниката предварително.\n\n#snimaipro #снимачнидни #реклама' },
  { topic: 'tips', hook: 'pov', text: 'POV: ден преди снимките си и разбираш, че ти трябва още една светлина. Спокойно, в snimai.pro има наличност в твоя град.\n\n#snimaipro #pov #осветление' },
  { topic: 'crew_community', hook: 'announcement', text: 'Запознай се с екипа: оператор с над 10 години опит в реклами и музикални клипове вече е в платформата. Виж профила и свободните дати.\n\n#snimaipro #екип #оператор' },
  { topic: 'crew_community', hook: 'question', text: 'Търсиш монтажист за клип до края на месеца? Публикувай проект и получи оферти от проверени професионалисти. Без посредници.\n\n#snimaipro #монтаж #хоратаотиндустрията' },
  { topic: 'crew_community', hook: 'relatable', text: 'Всеки продуцент знае: добрият екип прави половината работа. Благодарим на всички, които снимаха с нас този месец.\n\n#snimaipro #общност #продукция' },
  { topic: 'bts', hook: 'relatable', text: 'Зад кадър от снимачния ден: 6 сутринта, кафе и три куфара техника. Така изглежда една реклама отвътре.\n\n#snimaipro #задкадър #снимки' },
  { topic: 'bts', hook: 'pov', text: 'POV: ти си на площадката и всичко работи, защото техниката е проверена от собственика ѝ. Кадри от последния ни проект.\n\n#snimaipro #bts #видео' },
  { topic: 'partner', hook: 'announcement', text: 'Радваме се да обявим партньорство с Electricity. Заедно правим по-достъпна професионалната техника за българските творци.\n\n#snimaipro #electricity #партньори' },
  { topic: 'partner', hook: 'announcement', text: 'Audiogen вече е част от snimai.pro. Звукови решения за реклами, филми и подкасти, които можеш да наемеш заедно с камерата.\n\n#snimaipro #audiogen #звук' },
  { topic: 'partner', hook: 'list', text: 'Какво получаваш от нашите партньори: отстъпки за наем, приоритетна поддръжка и техника в ден на поръчка. Виж пълния списък в профила.\n\n#snimaipro #партньори #наем' },
  { topic: 'platform_howto', hook: 'list', text: 'Как работи snimai.pro в 4 стъпки: избираш техника, пращаш запитване, договаряш с собственика, вземаш и снимаш. Без скрити такси.\n\n#snimaipro #какработи #наемнатехника' },
  { topic: 'platform_howto', hook: 'question', text: 'Имаш техника, която стои в шкафа? Добави я в платформата и изкарвай от нея, докато не я ползваш. Регистрацията отнема 5 минути.\n\n#snimaipro #пасивенприход #техника' },
  { topic: 'platform_howto', hook: 'price_compare', text: 'Какво струва проект с наета техника спрямо купена? Сравнихме реални оферти за един рекламен ден. Резултатът ще те изненада.\n\n#snimaipro #бюджет #наемvsпокупка' },
  { topic: 'other', hook: 'relatable', text: 'Понеделник сутрин, имейли и чаша кафе. Хубава седмица на всички, които правят кадри!\n\n#snimaipro #понеделник' },
  { topic: 'other', hook: 'question', text: 'Коя е любимата ти фокусна дължина и защо? Чакаме мненията ви в коментарите.\n\n#snimaipro #обективи #общност' },
];

const FORMAT_BASE = {
  REELS: { reach: 7200, views: 1.7, like: 0.05, save: 0.012, share: 0.010 },
  CAROUSEL: { reach: 3200, views: 1.25, like: 0.045, save: 0.022, share: 0.006 },
  IMAGE: { reach: 2300, views: 1.15, like: 0.04, save: 0.009, share: 0.004 },
} as const;
type Fmt = keyof typeof FORMAT_BASE;

const TOPIC_MULT: Record<Topic, { reach: number; save: number; share: number }> = {
  gear_spotlight: { reach: 1.0, save: 1.0, share: 0.9 },
  tips: { reach: 1.1, save: 1.9, share: 1.3 },
  crew_community: { reach: 0.85, save: 0.7, share: 0.8 },
  bts: { reach: 1.2, save: 0.6, share: 1.0 },
  partner: { reach: 0.7, save: 0.5, share: 0.6 },
  platform_howto: { reach: 0.95, save: 1.4, share: 1.2 },
  other: { reach: 0.8, save: 0.5, share: 0.7 },
};
const HOOK_MULT: Record<HookType, { reach: number; share: number }> = {
  question: { reach: 1.0, share: 0.9 },
  price_compare: { reach: 1.25, share: 2.1 },
  pov: { reach: 1.3, share: 1.5 },
  list: { reach: 1.0, share: 1.2 },
  relatable: { reach: 1.15, share: 1.7 },
  announcement: { reach: 0.8, share: 0.7 },
  other: { reach: 0.9, share: 0.8 },
};

type Final = {
  reach: number; views: number; likes: number; comments: number; saved: number; shares: number;
  follows: number; profile_visits: number; avgWatch: number | null;
};

const now = Date.now();
const growth = (age: number, reels: boolean) => 1 - Math.exp(-(age + 0.7) / (reels ? 3.2 : 2.2));

function buildPosts(): { posts: PostLatest[]; history: Map<string, PostMetric[]> } {
  const posts: PostLatest[] = [];
  const history = new Map<string, PostMetric[]>();
  const N = 60;
  // Offsets in days before now, newest first. Two recent ones are too fresh (< 48h).
  const offsets: number[] = [0.6, 1.4];
  let off = 1.4;
  while (offsets.length < N) { off += between(2.0, 4.2); offsets.push(off); }
  const scale = 177 / offsets[N - 1];

  offsets.forEach((o, i) => {
    const ageDays = i < 2 ? o : o * scale + 1;
    // posting time: choose Sofia hour, convert to UTC approx (UTC+2/3)
    const hour = weighted<number>([[9, 1], [11, 2], [12, 3], [14, 1], [17, 2], [18, 3], [19, 4], [20, 3], [21, 1]]);
    const baseMs = now - ageDays * DAY;
    const d = new Date(baseMs);
    d.setUTCHours(hour - 2, Math.floor(between(0, 59)), 0, 0);
    let postedMs = d.getTime();
    if (postedMs > now - 3600000) postedMs = now - (i === 0 ? 14 : 30) * 3600000;
    const age = Math.max(0, Math.floor((now - postedMs) / DAY));

    const fmt: Fmt = weighted<Fmt>([['REELS', 45], ['CAROUSEL', 35], ['IMAGE', 20]]);
    const tpl = pick(TPLS);
    const caption = tpl.text.replace('{gear}', pick(GEAR));
    const hashtags = (caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((h) => h.slice(1).toLowerCase());
    const id = String(17900000000100000 + i * 37 + Math.floor(rnd() * 30));
    const f = FORMAT_BASE[fmt];
    const tm = TOPIC_MULT[tpl.topic];
    const hm = HOOK_MULT[tpl.hook];
    const reach = Math.max(300, Math.round(f.reach * tm.reach * hm.reach * Math.exp(gauss() * 0.42) * (1 + (180 - age) / 900)));
    const fin: Final = {
      reach,
      views: Math.round(reach * f.views * between(0.9, 1.15)),
      likes: Math.round(reach * f.like * between(0.7, 1.35)),
      comments: Math.round(reach * between(0.002, 0.007)),
      saved: Math.round(reach * f.save * tm.save * between(0.6, 1.5)),
      shares: Math.round(reach * f.share * tm.share * hm.share * between(0.55, 1.5)),
      follows: Math.round(reach * between(0.0015, 0.007)),
      profile_visits: Math.round(reach * between(0.012, 0.04)),
      avgWatch: fmt === 'REELS' ? Math.round(between(3200, 11000)) : null,
    };
    const reels = fmt === 'REELS';
    const rows: PostMetric[] = [];
    const lastDay = Math.min(age, 75);
    for (let dd = 0; dd <= lastDay; dd++) {
      const g = growth(dd, reels);
      const day = isoDay(postedMs + dd * DAY);
      const v = (x: number) => Math.round(x * g);
      const likes = v(fin.likes), comments = v(fin.comments), saved = v(fin.saved), shares = v(fin.shares);
      rows.push({
        post_id: id, captured_on: day, captured_at: new Date(postedMs + dd * DAY + 3 * 3600000).toISOString(),
        reach: v(fin.reach), views: v(fin.views), likes, comments, saved, shares,
        total_interactions: likes + comments + saved + shares,
        follows: v(fin.follows), profile_visits: v(fin.profile_visits), replies: null,
        avg_watch_time_ms: fin.avgWatch, total_watch_time_ms: fin.avgWatch ? Math.round(fin.avgWatch * v(fin.views)) : null,
        raw: {},
      });
    }
    const m = rows[rows.length - 1];
    const rate = (x: number | null) => (m.reach && m.reach > 0 && x != null ? x / m.reach : null);
    const post: PostLatest = {
      id, caption, media_type: fmt === 'REELS' ? 'VIDEO' : fmt === 'CAROUSEL' ? 'CAROUSEL_ALBUM' : 'IMAGE',
      product_type: fmt === 'REELS' ? 'REELS' : 'FEED', permalink: null, thumbnail_url: null, media_url: null,
      posted_at: new Date(postedMs).toISOString(), caption_length: [...caption].length, hashtags,
      like_count: m.likes, comments_count: m.comments,
      // Roughly 1 in 6 posts is not yet tagged, so the editing flow is visible.
      topic: rnd() < 0.16 ? null : tpl.topic, hook_type: rnd() < 0.16 ? null : tpl.hook,
      notes: rnd() < 0.12 ? 'Добро представяне в първите 3 секунди. Да повторим формата.' : null,
      first_seen_at: new Date(postedMs + 3600000).toISOString(), updated_at: m.captured_at,
      captured_on: m.captured_on, captured_at: m.captured_at,
      reach: m.reach, views: m.views, likes: m.likes, comments: m.comments, saved: m.saved, shares: m.shares,
      total_interactions: m.total_interactions, follows: m.follows, profile_visits: m.profile_visits, replies: null,
      avg_watch_time_ms: m.avg_watch_time_ms, total_watch_time_ms: m.total_watch_time_ms,
      engagement_rate: rate(m.total_interactions), save_rate: rate(m.saved), share_rate: rate(m.shares),
      comment_rate: rate(m.comments), follow_rate: rate(m.follows),
      too_fresh: now - postedMs < 48 * 3600000,
    };
    posts.push(post);
    history.set(id, rows);
  });
  posts.sort((a, b) => b.posted_at.localeCompare(a.posted_at));
  return { posts, history };
}

function buildAccount(posts: PostLatest[]) {
  const daily: AccountDaily[] = [];
  const snaps: AccountSnapshot[] = [];
  const byDay = new Map<string, number>();
  for (const p of posts) {
    const base = new Date(p.posted_at).getTime();
    [0.34, 0.2, 0.1, 0.05].forEach((w, k) => {
      const key = isoDay(base + k * DAY);
      byDay.set(key, (byDay.get(key) ?? 0) + (p.reach ?? 0) * w);
    });
  }
  let followers = 4180;
  const todayMs = new Date(isoDay(now)).getTime();
  for (let k = 180; k >= 1; k--) {
    const dayMs = todayMs - k * DAY;
    const day = isoDay(dayMs);
    const boost = byDay.get(day) ?? 0;
    const reach = Math.round(1900 + boost + between(-250, 350) + (180 - k) * 5);
    const interactions = Math.round(reach * between(0.035, 0.055));
    const gain = Math.max(-3, Math.round(boost / 1100 + between(0, 4) - 0.7));
    followers += gain;
    daily.push({
      day, reach, views: Math.round(reach * between(1.4, 1.8)), accounts_engaged: Math.round(reach * between(0.03, 0.05)),
      total_interactions: interactions, likes: Math.round(interactions * 0.62), comments: Math.round(interactions * 0.06),
      saves: Math.round(interactions * 0.14), shares: Math.round(interactions * 0.18),
      profile_links_taps: Math.round(reach * between(0.002, 0.006)), follower_gain: gain, raw: {},
      updated_at: new Date(dayMs + DAY + 5 * 3600000).toISOString(),
    });
    snaps.push({
      captured_on: day, username: 'snimai.pro', followers_count: followers, follows_count: 318,
      media_count: posts.filter((p) => p.posted_at.slice(0, 10) <= day).length, captured_at: new Date(dayMs + 5 * 3600000).toISOString(),
    });
  }
  return { daily, snaps };
}

function buildRuns(): IngestRun[] {
  const runs: IngestRun[] = [];
  const msgs: Array<[string, string, number]> = [
    ['ok', 'Синхронизирани публикации и статистики за последните 60 дни.', 18],
    ['ok', 'Синхронизирани публикации и статистики за последните 60 дни.', 18],
    ['ok', 'Метриката profile_visits беше отхвърлена за REELS и е пропусната.', 17],
    ['error', 'Instagram API върна ограничение на заявките (код 4). Опитът беше прекратен, следващият ще продължи.', 3],
    ['ok', 'Токенът беше подновен. Синхронизирани публикации и статистики.', 19],
    ['ok', 'Синхронизирани публикации и статистики за последните 60 дни.', 18],
    ['ok', 'Първоначално зареждане на цялата история.', 60],
  ];
  const t0 = new Date(isoDay(now) + 'T05:17:00Z').getTime();
  msgs.forEach(([status, message, count], i) => {
    let start = t0 - i * DAY;
    if (start > now) start -= DAY;
    runs.push({
      id: 100 - i, started_at: new Date(start).toISOString(),
      finished_at: new Date(start + (status === 'error' ? 9000 : 41000)).toISOString(),
      status, posts_synced: count, message,
    });
  });
  return runs;
}

// ---------- v2 mock: results and planner ----------
const OWNERS = ['demo@snimai.pro', 'smm@snimai.pro'];
const uid = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/[x]/g, () => Math.floor(Math.random() * 16).toString(16)));

function buildResults(posts: PostLatest[]): PostResult[] {
  const out: PostResult[] = [];
  const today = sofiaYmd(now);
  const pool = posts.filter((p) => !p.too_fresh);
  let id = 1;
  // Roughly every third settled post has manual results, so ~20 of 58.
  pool.forEach((p, idx) => {
    if (idx % 3 !== 1 && idx !== 0) return;
    const entries = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < entries; k++) {
      const day = addDays(sofiaYmd(p.posted_at), 2 + k * 6 + Math.floor(rnd() * 4));
      if (day > today) continue;
      const hot = weighted<number>([[0, 4], [1, 3], [2, 2], [3, 1]]);
      out.push({
        id: id++, post_id: p.id, entry_date: day,
        rentals: hot, inquiries: Math.round(between(0, 4) + hot * 2), signups: Math.round(between(0, 3)),
        note: k === 0 && rnd() < 0.5 ? pick(['Запитвания основно в Instagram DM', 'Двама клиенти след историята', 'Позвъни партньор', 'Регистрации от линка в профила']) : null,
        created_by: pick(OWNERS), created_at: new Date(sofiaToIso(day, '10:30')).toISOString(),
      });
    }
  });
  return out;
}

function buildPlans(posts: PostLatest[]): PlannedPost[] {
  const out: PlannedPost[] = [];
  const today = sofiaYmd(now);
  const stamp = new Date(now - 6 * DAY).toISOString();
  const base = (o: Partial<PlannedPost> & Pick<PlannedPost, 'title'>): PlannedPost => ({
    id: uid(), format: 'REELS', status: 'idea', planned_for: null, topic: null, hook_type: null, hook: null,
    caption: null, script: null, notes: null, owner: OWNERS[0], linked_post_id: null, created_by: OWNERS[0],
    created_at: stamp, updated_at: stamp, ...o,
  });
  const at = (offset: number, hm: string) => sofiaToIso(addDays(today, offset), hm);

  // Past: published plans linked to real mock posts (settled, newest first).
  const linked = posts.filter((p) => !p.too_fresh).slice(0, 14).filter((_, i) => i % 2 === 0).slice(0, 7);
  for (const p of linked) {
    const first = p.caption.split('\n')[0];
    const title = (first.split(/[.?!]/)[0] || first).slice(0, 64).trim();
    out.push(base({
      title, format: planFormatOfPost(p), status: 'published', planned_for: p.posted_at, topic: p.topic, hook_type: p.hook_type,
      hook: first.slice(0, 90), caption: p.caption, linked_post_id: p.id, owner: pick(OWNERS),
      notes: p.notes, script: planFormatOfPost(p) === 'REELS' ? '0 до 3 сек: hook с въпроса\n3 до 15 сек: примери от техниката\n15 до 25 сек: CTA към snimai.pro' : null,
    }));
  }
  out.push(base({
    title: 'Giveaway: ден наем на камера', format: 'REELS', status: 'cancelled', planned_for: at(-4, '19:00'), topic: 'other',
    notes: 'Отказано: първо уточняваме правилата с адвоката.',
  }));

  // Upcoming
  out.push(
    base({
      title: 'Сравнение: наем или покупка на Sony FX3', format: 'REELS', status: 'scheduled', planned_for: at(1, '18:00'),
      topic: 'gear_spotlight', hook_type: 'price_compare', hook: 'Купуваш FX3 за един проект? Първо виж тази сметка.',
      caption: 'Купуваш Sony FX3 за един проект или го наемаш? Наемът за ден излиза под 3% от цената на покупката. Резервирай в snimai.pro.\n\n#snimaipro #наемнатехника',
      script: '0 до 3 сек: "Купуваш FX3 за един проект?"\n3 до 12 сек: цена на покупка срещу наем за 3 дни\n12 до 20 сек: календар в платформата\n20 до 25 сек: CTA',
    }),
    base({
      title: '5 неща при получаване на наета камера', format: 'CAROUSEL', status: 'scheduled', planned_for: at(3, '12:00'),
      topic: 'tips', hook_type: 'list', hook: '5 неща, които да провериш преди да подпишеш приемането',
      caption: 'Батерии, карти, сензор, обектив, кабели. Запази си списъка за следващата снимачна.\n\n#snimaipro #съвети',
      script: 'Слайд 1: заглавие\nСлайд 2: батерии\nСлайд 3: карти\nСлайд 4: сензор\nСлайд 5: обектив\nСлайд 6: кабели и CTA',
    }),
    base({ title: 'Партньор на седмицата: Electricity', format: 'IMAGE', status: 'scheduled', planned_for: at(6, '19:00'), topic: 'partner', hook_type: 'announcement', owner: OWNERS[1] }),
    base({
      title: 'Нова техника: Sigma 35mm f/1.4', format: 'IMAGE', status: 'ready', planned_for: at(2, '11:00'), topic: 'gear_spotlight', hook_type: 'announcement',
      caption: 'Нова техника в платформата: Sigma 35mm f/1.4. Наеми я директно от собственика.', owner: OWNERS[1],
    }),
    base({ title: 'Story: анкета за любима фокусна дължина', format: 'STORY', status: 'ready', planned_for: at(9, '18:00'), topic: 'other', hook_type: 'question' }),
    base({ title: 'POV: ден преди снимките', format: 'REELS', status: 'draft', planned_for: at(5, '20:00'), topic: 'tips', hook_type: 'pov', hook: 'POV: утре е снимачният ден и ти трябва още една светлина.', script: '0 до 3 сек: POV надпис\n3 до 10 сек: суетене с куфарите\n10 до 15 сек: snimai.pro наличност' }),
    base({ title: 'Как да добавиш техника в платформата', format: 'CAROUSEL', status: 'draft', planned_for: at(8, '12:00'), topic: 'platform_howto', hook_type: 'question', owner: OWNERS[1] }),
    base({ title: 'Оператор на седмицата', format: 'REELS', status: 'draft', planned_for: at(12, '18:00'), topic: 'crew_community', hook_type: 'announcement' }),
  );

  // Backlog
  out.push(
    base({ title: 'Обективи под 100 € на ден: топ 5', format: 'CAROUSEL', topic: 'gear_spotlight', hook_type: 'list', hook: 'Топ 5 обектива, които можеш да наемеш под 100 € на ден' }),
    base({ title: 'Как да изчислиш колко карта ти трябва', format: 'CAROUSEL', topic: 'tips', hook_type: 'question', status: 'draft', notes: 'Формулата за 4K 25 к/с и за 4K 50 к/с.' }),
    base({ title: 'Интервю със собственик на техника', format: 'REELS', topic: 'crew_community', hook_type: 'relatable', owner: OWNERS[1] }),
    base({ title: 'Монтажист на седмицата', format: 'IMAGE', topic: 'crew_community', hook_type: 'announcement' }),
    base({ title: 'Чеклист при връщане на наета техника', format: 'CAROUSEL', topic: 'tips', hook_type: 'list' }),
    base({ title: 'Дрон или gimbal за музикален клип', format: 'REELS', topic: 'gear_spotlight', hook_type: 'question', hook: 'Дрон или gimbal за клипа? Зависи от едно нещо.' }),
    base({ title: 'Отстъпка за екипи при партньор', format: 'STORY', topic: 'partner', hook_type: 'announcement' }),
    base({ title: 'Митове: наемът на техника е скъп', format: 'REELS', topic: 'platform_howto', hook_type: 'price_compare', hook: 'Мит: наемът е по-скъп от покупката. Проверяваме с цифри.', owner: null }),
  );
  return out;
}

export function createMockApi(): DataApi {
  const { posts, history } = buildPosts();
  const { daily, snaps } = buildAccount(posts);
  const runs = buildRuns();
  const results = buildResults(posts);
  const plans = buildPlans(posts);
  let resultSeq = results.length + 100;
  // Montage demo: the first job belongs to a Reels plan, whose script is the demo script.
  const montagePlan = plans.find((p) => p.format === 'REELS' && p.title.startsWith('Сравнение'));
  if (montagePlan && !montagePlan.script) montagePlan.script = DEMO_SCRIPT;
  const mont = buildMontageSeed(montagePlan?.id ?? null);
  const assets = buildAssetSeed();
  const sleep = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  const nowIso = () => new Date().toISOString();

  const totals = (postId: string) => {
    let rentals = 0, inquiries = 0, signups = 0;
    for (const r of results) if (r.post_id === postId) { rentals += r.rentals; inquiries += r.inquiries; signups += r.signups; }
    return { rentals, inquiries, signups };
  };
  const overview = (p: PostLatest): PostOverview => ({ ...p, ...totals(p.id) });
  const checkLink = (planId: string | null, postId: string | null | undefined) => {
    if (postId && plans.some((x) => x.linked_post_id === postId && x.id !== planId)) {
      throw new Error('Тази публикация вече е свързана с друг план.');
    }
  };

  return {
    demo: true,
    async isAllowed() { return true; },
    async getPosts() { await sleep(); return posts.map(overview); },
    async getPost(id): Promise<PostDetail | null> {
      await sleep(80);
      const post = posts.find((p) => p.id === id);
      return post ? { post: overview(post), history: history.get(id) ?? [] } : null;
    },
    async updatePostTags(id, patch: PostTagPatch) {
      await sleep(250);
      const p = posts.find((x) => x.id === id);
      if (!p) throw new Error('Публикацията не е намерена.');
      Object.assign(p, patch, { updated_at: new Date().toISOString() });
    },
    async getAccountDaily() { await sleep(); return daily.slice(); },
    async getSnapshots() { await sleep(); return snaps.slice(); },
    async getIngestRuns() { await sleep(); return runs.slice(); },

    async getPostResults(postId) {
      await sleep(60);
      return results.filter((r) => r.post_id === postId)
        .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.id - a.id).map((r) => ({ ...r }));
    },
    async getAllResults() { await sleep(60); return results.map((r) => ({ ...r })); },
    async addPostResult(input) {
      await sleep(150);
      if (!posts.some((p) => p.id === input.post_id)) throw new Error('Публикацията не е намерена.');
      const row: PostResult = { id: ++resultSeq, ...input, note: input.note || null, created_by: 'demo@snimai.pro', created_at: nowIso() };
      results.push(row);
      return { ...row };
    },
    async updatePostResult(id, patch) {
      await sleep(150);
      const r = results.find((x) => x.id === id);
      if (!r) throw new Error('Записът не е намерен.');
      Object.assign(r, patch);
      return { ...r };
    },
    async deletePostResult(id) {
      await sleep(120);
      const i = results.findIndex((x) => x.id === id);
      if (i >= 0) results.splice(i, 1);
    },

    async getPlannedPosts() { await sleep(); return plans.map((p) => ({ ...p })); },
    async createPlannedPost(input) {
      await sleep(150);
      checkLink(null, input.linked_post_id);
      const row: PlannedPost = {
        format: 'REELS', status: 'idea', planned_for: null, topic: null, hook_type: null, hook: null, caption: null, script: null,
        notes: null, owner: null, linked_post_id: null, ...input,
        id: uid(), created_by: 'demo@snimai.pro', created_at: nowIso(), updated_at: nowIso(),
      };
      plans.push(row);
      return { ...row };
    },
    async updatePlannedPost(id, patch) {
      await sleep(120);
      const p = plans.find((x) => x.id === id);
      if (!p) throw new Error('Планът не е намерен.');
      if (patch.linked_post_id !== undefined) checkLink(id, patch.linked_post_id);
      Object.assign(p, patch, { updated_at: nowIso() });
      return { ...p };
    },
    async deletePlannedPost(id) {
      await sleep(120);
      const i = plans.findIndex((x) => x.id === id);
      if (i >= 0) plans.splice(i, 1);
      for (const j of mont.jobs) if (j.plan_id === id) j.plan_id = null; // on delete set null
    },

    async getEditJobs() {
      await sleep();
      return mont.jobs.map((j) => ({ ...j })).sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    async createEditJob(input) {
      await sleep(200);
      const row: EditJob = {
        plan_id: null, language: 'bg', timeline_fps: null, ...input, caption_style: input.caption_style ?? 'A',
        script: input.script?.trim() ? input.script : null,
        id: uid(), script_lines: input.script_lines ?? [], script_doc: input.script_doc ?? null, status: 'queued', progress: 0, message: null, created_by: 'demo@snimai.pro',
        created_at: nowIso(), started_at: null, finished_at: null,
      };
      mont.jobs.push(row);
      return { ...row };
    },
    async getEditJob(id) {
      await sleep(100);
      const job = mont.jobs.find((j) => j.id === id);
      if (!job) return null;
      const clips = mont.clips.filter((c) => c.job_id === id).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      return {
        job: { ...job },
        clips: clips.map((c) => ({ ...c })),
        segments: mont.segments.filter((s) => s.job_id === id).sort((a, b) => a.clip_id - b.clip_id || a.idx - b.idx).map((s) => ({ ...s })),
        takes: mont.takes.filter((t) => t.job_id === id).sort((a, b) => a.line_idx - b.line_idx || a.rank - b.rank).map((t) => ({ ...t })),
      };
    },
    async setChosenTake(jobId, lineIdx, takeId) {
      await sleep(120);
      const line = mont.takes.filter((t) => t.job_id === jobId && t.line_idx === lineIdx);
      if (takeId != null && !line.some((t) => t.id === takeId)) throw new Error('Дублът не е намерен.');
      for (const t of line) t.chosen = t.id === takeId;
    },
    async setCaptionStyle(id, style) {
      await sleep(80);
      const job = mont.jobs.find((j) => j.id === id);
      if (!job) throw new Error('Обработката не е намерена.');
      job.caption_style = style;
    },
    async deleteEditJob(id) {
      await sleep(150);
      const drop = <T extends { job_id: string }>(arr: T[]) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i].job_id === id) arr.splice(i, 1); };
      drop(mont.clips); drop(mont.segments); drop(mont.takes); drop(mont.variants);
      const i = mont.jobs.findIndex((j) => j.id === id);
      if (i >= 0) mont.jobs.splice(i, 1);
    },
    async requeueEditJob(id) {
      await sleep(150);
      const job = mont.jobs.find((j) => j.id === id);
      if (!job) throw new Error('Обработката не е намерена.');
      const drop = <T extends { job_id: string }>(arr: T[]) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i].job_id === id) arr.splice(i, 1); };
      drop(mont.clips); drop(mont.segments); drop(mont.takes);
      Object.assign(job, { status: 'queued', progress: 0, message: null, started_at: null, finished_at: null });
      return { ...job };
    },

    async getVariants(jobId) {
      await sleep(100);
      // Demo of the renderer: queued variants start after a while, rendering ones advance on every poll.
      for (const v of mont.variants) {
        if (v.job_id !== jobId) continue;
        // Same demo of the final render: queued starts after a while, rendering advances on every poll.
        if (v.final_status === 'queued' && Date.now() - Date.parse(v.final_requested_at ?? v.updated_at) > 6000) Object.assign(v, { final_status: 'rendering', final_progress: 10, final_message: 'Рендериране на финала' });
        else if (v.final_status === 'rendering') {
          const p = Math.min(100, v.final_progress + 30);
          Object.assign(v, p >= 100
            ? { final_status: 'ready', final_progress: 100, final_message: null, final_drive_file_id: `demo-${v.id}`, final_drive_url: 'https://drive.google.com/file/d/demo/view', final_size_bytes: 31_700_000, final_finished_at: nowIso() }
            : { final_progress: p });
        }
        if (v.status === 'queued' && Date.now() - Date.parse(v.updated_at) > 8000) Object.assign(v, { status: 'rendering', progress: 10, message: 'Рендериране', updated_at: nowIso() });
        else if (v.status === 'rendering') {
          const p = Math.min(100, v.progress + 30);
          Object.assign(v, p >= 100
            ? { status: 'ready', progress: 100, message: null, duration_s: v.duration_s ?? 8, preview_path: `${v.job_id}/${v.id}.mp4`, preview_expires_at: new Date(Date.now() + 7 * 864e5).toISOString() }
            : { progress: p }, { updated_at: nowIso() });
        }
      }
      return mont.variants.filter((v) => v.job_id === jobId).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((v) => ({ ...v, items: [...v.items] }));
    },
    async getAllVariants() {
      await sleep(60);
      return mont.variants.map((v) => ({ ...v, items: [] }));
    },
    async createVariant(input) {
      await sleep(200);
      const row: EditVariant = {
        ...input, id: uid(), status: 'queued', progress: 0, message: null, preview_path: null, preview_expires_at: null,
        timeline: null, final_status: null, final_progress: 0, final_message: null, final_drive_file_id: null, final_drive_url: null,
        final_size_bytes: null, final_requested_at: null, final_finished_at: null,
        selected: false, created_by: 'demo@snimai.pro', created_at: nowIso(), updated_at: nowIso(),
      };
      mont.variants.push(row);
      return { ...row };
    },
    async selectVariant(jobId, variantId) {
      await sleep(100);
      if (!mont.variants.some((v) => v.id === variantId && v.job_id === jobId)) throw new Error('Вариантът не е намерен.');
      for (const v of mont.variants) if (v.job_id === jobId) v.selected = v.id === variantId;
    },
    async deleteVariant(id) {
      await sleep(120);
      const i = mont.variants.findIndex((v) => v.id === id);
      if (i >= 0) mont.variants.splice(i, 1);
    },
    async requeueVariant(id) {
      await sleep(120);
      const v = mont.variants.find((x) => x.id === id);
      if (!v) throw new Error('Вариантът не е намерен.');
      Object.assign(v, { status: 'queued', progress: 0, message: null, preview_path: null, preview_expires_at: null, updated_at: nowIso() });
      return { ...v };
    },
    async requestFinal(id) {
      await sleep(150);
      const v = mont.variants.find((x) => x.id === id);
      if (!v) throw new Error('Вариантът не е намерен.');
      Object.assign(v, { final_status: 'queued', final_progress: 0, final_message: null, final_requested_at: nowIso(), final_finished_at: null });
      return { ...v, items: [...v.items] };
    },

    async getBrandAssets() {
      await sleep(80);
      return assets.map((a) => ({ ...a })).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    },
    async uploadBrandAsset(input) {
      await sleep(250);
      if (assets.some((a) => a.kind === input.kind && a.name === input.name)) throw new Error('Вече има файл с това име.');
      const row: BrandAsset = {
        id: uid(), kind: input.kind, name: input.name, storage_path: `${input.kind}/${uid()}`, is_default: false, duration_s: null, bpm: null,
        license: input.license ?? null, source_url: input.source_url ?? null, notes: input.notes ?? null, created_by: 'demo@snimai.pro', created_at: nowIso(),
      };
      assets.push(row);
      if (input.is_default) { for (const a of assets) if (a.kind === row.kind) a.is_default = a === row; }
      return { ...row };
    },
    async setDefaultBrandAsset(id) {
      await sleep(80);
      const t = assets.find((a) => a.id === id);
      if (!t) throw new Error('Файлът не е намерен.');
      for (const a of assets) if (a.kind === t.kind) a.is_default = a === t;
    },
    async deleteBrandAsset(id) {
      await sleep(80);
      const i = assets.findIndex((a) => a.id === id);
      if (i >= 0) assets.splice(i, 1);
    },

    async getPreviewUrl(path) {
      await sleep(60);
      const v = mont.variants.find((x) => x.preview_path === path);
      if (!v) throw new Error('Прегледът не е намерен.');
      if (v.preview_expires_at && Date.parse(v.preview_expires_at) < Date.now()) throw new Error('Прегледът е изтекъл.');
      const file = v.kind === 'short' ? 'short' : v.kind === 'hook' ? 'hook' : 'main';
      return `${import.meta.env.BASE_URL}demo/variant-${file}.mp4`;
    },
  };
}
