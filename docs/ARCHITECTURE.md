# snimai.pro Social Hub: architecture

Single source of truth for the build. Owned by the architect. Workers must not change
the database contract (`supabase/migrations/0001_init.sql`) without asking.

## Goal (v1)

Private web dashboard with every snimai.pro Instagram post and all its stats, stored
historically, so the social media team can see what works. v1 scope: **post analytics only**.
Later phases (not now): content planner, AI insights, Stories capture, comments feed.

## Stack

| Part | Choice | Where |
|---|---|---|
| Web app | Vite + React 18 + TypeScript + Tailwind + Recharts + react-router (HashRouter) | `web/`, deployed to Vercel (`web/vercel.json`) |
| Auth + DB | Supabase (Postgres, email magic link login, RLS, allow-list table) | `supabase/` |
| Ingest | Node 20 + TypeScript (tsx), runs in GitHub Actions on cron | `ingest/`, `.github/workflows/ingest.yml` |
| Deploy | Vercel Git integration builds `web/` on every push to main | Vercel dashboard |

## Data flow

1. `ingest.yml` runs daily at 05:17 UTC (and manually via workflow_dispatch).
2. Ingest reads the Instagram token from `app_secrets` (key `ig_token`), falling back to the
   `IG_TOKEN` Actions secret on first run. Refreshes it if older than 7 days.
3. Pulls profile, all media (paged, newest first; full history on first run, last 60 days
   afterwards), per-media insights, last 30 days of account insights.
4. Upserts into Supabase with the service role key. One `post_metrics` row per post per day.
5. Logs the run in `ingest_runs`.
6. Web app reads tables and the `post_latest` view as an authenticated, allow-listed user.

## Instagram API facts (Instagram API with Instagram Login)

- Host `https://graph.instagram.com/v25.0/`, path `me/...`, token in `access_token` query param.
- Media fields: `id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url`
- Media insights `GET {id}/insights?metric=...`
  - REELS: reach,views,likes,comments,saved,shares,total_interactions,ig_reels_avg_watch_time,ig_reels_video_view_total_time
  - FEED: reach,views,likes,comments,saved,shares,total_interactions,profile_visits,follows
  - Any metric may be rejected: retry one by one, remember rejected metrics per product type, never fail the whole run.
- Account insights `GET me/insights?metric=reach,views,accounts_engaged,total_interactions,likes,comments,saves,shares,profile_links_taps&period=day&metric_type=total_value&since&until` (max 30 days). Per-day values: call one day at a time OR use `follower_count` (period=day time series).
- Refresh: `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=...`
- Data lags up to 48h. Carousel children have no insights.

## Secrets (GitHub Actions secrets, never committed)

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `IG_TOKEN` (ingest);
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (Vercel environment variables). Anon key is public by design; RLS protects data.

## Web app pages (v1)

1. **Login**: magic link email. Not allow-listed users see "no access".
2. **Overview**: KPI tiles (followers + gain, 30d reach, 30d interactions, avg engagement, save and share rate), reach and follower trend charts, top 5 and bottom 5 posts by share rate, last sync status.
3. **Posts**: grid and table toggle; thumbnail, date, type, topic, hook, reach, views, ER, save rate, share rate; sort any column; filters: type, topic, hook, date range, search caption; too-fresh badge.
4. **Post detail**: thumbnail and caption, link to Instagram, all metrics, rates vs account average, growth chart from `post_metrics` history, edit topic/hook/notes.
5. **Compare**: averages grouped by format, topic, hook, weekday, posting hour (Sofia time), caption length bucket; heatmap weekday x hour.
6. **Sync**: last `ingest_runs`, how to trigger a run.

Demo mode: if `VITE_SUPABASE_URL` is missing, the app runs on bundled realistic mock data
so it can be previewed without a backend.

## Brand

Yellow `#F2C314`, black `#1A1A14`, cream `#EAE4DA`, red `#C63F3E`, orange `#ED773C`,
green `#245E55`, pink `#EAA7C7`. Headings serif (Bodoni-like, e.g. "Bodoni Moda"),
body clean sans (e.g. "Inter" as Garet stand-in). UI language Bulgarian. Never use em dashes in UI copy. Currency €.

## v2: planner, results, followers (contract: `supabase/migrations/0002_planner_results.sql`)

Decisions: plan only (no auto-publish to Instagram); manual results are rentals, inquiries, sign-ups (no €).

### Data
- `post_results`: manual log entries per post (rentals, inquiries, signups, note, entry_date). Many entries per post, summed in `post_results_totals`.
- `post_overview` view = `post_latest` + summed results. Lists, rankings and Compare read from it.
- `planned_posts`: planner items. `planned_for` null = backlog idea. Status flow idea > draft > ready > scheduled > published (or cancelled). `linked_post_id` ties a plan to the real Instagram post (unique).
- Team (allowed_users) has full CRUD on both tables via RLS.

### Auto-link (ingest)
After posts are upserted, every plan with status `ready` or `scheduled`, no `linked_post_id`, and a `planned_for` within 36 hours of a post's `posted_at` and the same format gets linked to the closest such post and set to `published`. Format mapping: REELS -> REELS; FEED + CAROUSEL_ALBUM -> CAROUSEL; FEED + IMAGE/VIDEO -> IMAGE; STORY -> STORY. A post already linked to a plan is skipped. Manual link/unlink is also possible in the UI.

### Followers vs posts
- Daily follower gain from `account_daily.follower_gain`, total from `account_snapshots.followers_count`.
- Attributed followers for a post = follower gain on the post's Sofia day + the next day, split evenly between posts published in the same window. Shown next to the post's own `follows` metric (FEED only, from Instagram).

### Web (new / changed)
1. **Планер** (`/planner`): month calendar + week view + backlog column; drag a card to another day; board view by status; editor drawer (title, format, status, date+time Sofia, topic, hook type, hook, caption, script, notes, owner, link to existing post). Filters by format/status/owner.
2. **Последователи** (`/followers`): daily follower gain bars with post markers on the dates; total followers line; table of posts ranked by attributed followers and by `follows`.
3. **Резултати**: on Post detail a panel to add/edit/delete result entries and totals. Posts table and Overview show rentals, inquiries, sign-ups; Overview gets "top posts by rentals".
4. Compare gets the three result metrics as selectable measures.

## v3: Монтажна работилница (contract: `supabase/migrations/0003_montage.sql`)

Goal: cut the two slowest parts of editing (subtitles, picking the right take) for a team that edits in
**DaVinci Resolve**, shoots on **phones and cameras** (no multicam, no separate audio), and mostly records talking.

### Flow
1. Team drops raw clips into a Google Drive folder shared (Viewer) with the worker's Google service account.
2. In the Hub ("Монтаж" page) they create a job: title, Drive folder link, optional plan (script prefilled from `planned_posts.script`), script text, optional timeline fps. Row inserted with status `queued`.
3. Worker (`worker/`, Python 3.11, GitHub Actions `montage.yml`, cron every 15 min + manual) claims the oldest queued job (`update ... set status='processing' where id=? and status='queued'`), then per clip: download from Drive (one at a time, delete after), ffprobe metadata, extract 16 kHz mono WAV, transcribe with **faster-whisper large-v3-turbo int8 on CPU**, language from job, `word_timestamps=True`, VAD on. Writes `edit_clips`, `edit_segments`; updates `progress` and `message` as it goes.
4. If the job has a script: split into lines (`script_lines`), find candidate takes per line, score, rank, mark rank 1 as `chosen`. Without a script: no takes.
5. Status `done` (or `error` with a readable message). The Drive file is never modified; nothing is written back to Drive.
6. Web app shows takes per line, lets the team switch `chosen`, and **generates FCPXML and SRT in the browser** from DB rows (instant, no re-run).

### Script splitting
Every line break starts a new line. Also split on sentence ends (`.`, `!`, `?`, `…`) while keeping abbreviations together; a line longer than 25 words splits at the nearest comma. Trim, drop empties. Store in `script_lines`.

### Take finding and scoring (worker)
- Normalise text: lowercase, `ё`->`е`, strip punctuation, collapse spaces; numbers stay as said.
- Candidate span = contiguous run of words (from all segments of a clip, across segment boundaries) whose length is 60% to 160% of the line's word count; similarity = `rapidfuzz.fuzz.ratio` on normalised strings / 100. Keep local maxima, merge overlapping spans (keep best), threshold 0.55.
- Fillers (Bulgarian): `ъъ, ъ, ммм, ам, ами, значи, демек, такова, нали` when standalone. Restarts: a word or 2-word run repeated back to back, or the take's first 1-3 words appearing again within the first 40% of the take.
- `score = 0.60*similarity + 0.15*(1 - min(fillers,4)/4) + 0.10*(1 - min(restarts,3)/3) + 0.10*recency + 0.05*pace`, where recency = rank of the take's recording order among this line's candidates mapped to 0..1 (later = higher), pace = 1 if 2.0 <= words_per_sec <= 3.8 else 0.5.
- Keep top 5 per line by score, `rank` 1..5, rank 1 `chosen`.

### Timeline export (web, `web/src/lib/montage/`)
- **FCPXML 1.9** (`<fcpxml version="1.9">`): one `<format>` for the timeline (fps from job, else most common clip fps rounded to 23.976/24/25/29.97/30/50/59.94/60, size 1080x1920), one `<asset>` per used clip with `<media-rep kind="original-media" src="file:///{name}"/>` (DaVinci relinks by name), `<library><event><project><sequence><spine>` with `<asset-clip>` per chosen take in line order. All times rational `N/Ds` snapped to timeline frames; take in/out padded by 0.12 s handles clamped to clip bounds; `start` honours source timecode if present. Markers on each clip with the script line text.
- **No-script / all-clips timeline**: every clip in sort order, a marker at each segment start with its text.
- **SRT** for the cut timeline built from the chosen takes' words: max 2 lines, 42 chars per line, 1 to 6 s per cue, split at punctuation/pauses > 0.4 s, timings shifted to timeline positions. Plus per-clip SRT and a plain transcript `.txt`.
- Downloads named `{job title}_timeline.fcpxml`, `{job title}.srt`, etc. A short in-app guide: put the downloaded clips in one folder, DaVinci > File > Import > Timeline > pick the .fcpxml, relink to that folder; subtitles: drag the .srt onto the timeline.

### Re-run and recovery
"Пусни отново" in the web deletes the job's clips (segments and takes cascade) and resets it to `queued`, so the worker always starts clean. A job still `processing` 6 hours after `started_at` is treated as dead and queued again by the worker.

### Privacy
Repo is public: worker logs only counts and timings, never transcript text, file names or script. No GitHub artifacts. Secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`.

## v3.1: Styled captions (contract: `supabase/migrations/0004_caption_styles.sql`)

Measured from the team's published Reels (frame-by-frame, against Whisper word timings), then
adapted to the team's decision: **font Helvetica Neue, colour only `#F0C808`**. Two presets, chosen
per job (`edit_jobs.caption_style`). All sizes are for a 1080x1920 frame.

| | A "Диалог" (default) | B "Влог" |
|---|---|---|
| Font | Helvetica Neue **Heavy** (upright) | Helvetica Neue **Medium Italic** |
| Size | 58 px | 55 px |
| Letter spacing | -0.01 em | -0.024 em, plus 0.9 px same-colour stroke (weight match) |
| Colour | `#F0C808` | `#F0C808` |
| Effects | soft shadow: rgba(0,0,0,0.62), blur 22 px, no offset, no outline | none |
| Position | block centred horizontally, block **vertical centre at 78.3%** (y=1503) | centre at **66.7%** (y=1280) |
| Lines | up to 2, line height 1.18 em, wrap at 900 px | always 1 line, max width 960 px |
| Chunk | a phrase: up to 9 words / 2 lines; break at sentence end, comma, or pause > 0.4 s | 2 to 4 words (hard max 6, max ~24 chars); break at punctuation or pause > 0.3 s |
| Text | keep `? ! ,`, drop a final `.`; keep original case | keep `? ! ,`, drop `.`; keep original case |
| In | first word start + 0.20 s | first word start + 0.15 s |
| Out | last word end + 0.15 s (never past next cue in) | last word end + 0.04 s |
| Min duration | 0.7 s | 0.3 s |
| Gap fill | gaps < 0.25 s close by extending the previous cue | gaps < 0.2 s close |
| Animation | none (hard in, hard out) | in over 0.24 s: slides up 12 px to place, opacity 0 to 1 in first 2 frames, blur clears left to right (per character stagger, start blur 10 px). Hard out |

Notes: Bulgarian text; timings are relative to Whisper word timestamps (that is what the measurement was made against). Cue times are mapped onto the cut timeline (chosen takes, with handles) and snapped to timeline frames.

### Export (browser, no worker)
- Each cue is rendered on a transparent 1080x1920 canvas as PNG (`captions/cap_0001.png`, ...). Style B also renders its entry animation as one PNG per timeline frame for the 0.24 s (`cap_0001_in_01.png` ...), followed by the static PNG for the rest of the cue.
- Captions are added to the **cut FCPXML** as connected stills (`<video>` referencing image assets, `lane="1"`) attached to the spine clip under each cue's start; one import in DaVinci gives takes on V1 and captions on V2. A captions-only FCPXML (gap + stills) is also offered.
- SRT export uses the same chunking and timing as the selected style.
- Download: zip with the FCPXML(s), `captions/` folder and SRT. Guide: unzip next to the clips, import the timeline, relink to that folder.

### Fonts
Helvetica Neue is licensed: never committed. Team uploads `HelveticaNeueHeavy.otf` and `HelveticaNeueMediumItalic.otf` once in the Hub (Монтаж > Шрифтове) to the private `brand-fonts` bucket; the web loads them via signed URLs with the `FontFace` API before rendering. If missing, export is blocked with a clear message and a link to upload.

## v4 stage 1: Variants with previews (contract: `supabase/migrations/0005_variants.sql`)

Direction: the team wants to finish Reels **inside the Hub, without DaVinci**. Stage 1 = automatic
variants of a processed job, each rendered as a **540x960 preview MP4 with burned-in styled captions**,
watched side by side in the Hub. Later stages: editor + full-quality final render to Drive "готови"
(stage 2), visual scoring + B-roll (3), music, LUT (.cube), zooms, idea-to-shot-list (4).

### Variant rules (pure TS, `web/src/lib/montage/variants.ts`, used by the renderer and the web)
Only for jobs with a script and at least one line with a take. Items use each line's **chosen** take
(fallback rank 1); lines without a take are skipped.
- `main` "Основен": all lines in script order.
- `short` "Кратък": start from main; while total > 30 s, drop the line with the lowest score, never
  dropping the first or the last line; skipped if main is already <= 30 s.
- `hook` "Друг hook": the line with the strongest hook moved to the front: a line ending in `?` wins,
  else the highest scoring line among lines 2..n; rest in order. Skipped if fewer than 3 lines or if
  the result equals main.
- `alt` "Други дублове": rank-2 take per line where one exists (only on request from the web).
- `custom`: created by the web from the current choices ("Направи вариант от избора").
Duration = sum of (out_s - in_s + 2 * handle) per item. All default variants use the job's caption style.

### Renderer (`render/`, Node 22 + TypeScript via tsx, runs in `montage.yml` after the Python worker)
1. If a job is `done`, has a script and has no variants yet: create the default variants (status queued).
2. Claim queued variants one by one (`update ... set status='rendering' where id=? and status='queued'`).
3. Load job, clips, segments (for word timings), takes. Build cut plan + caption cues with the
   **same TS modules as the web export** (`web/src/lib/montage/*`), so previews match the FCPXML/SRT.
4. Download only the needed clips from Drive (googleapis with Application Default Credentials from the
   keyless auth step, or the JSON key if set), one at a time into a temp dir, reused across variants of a job.
5. Captions: render the PNGs with the same `captionRender` code on `@napi-rs/canvas`, fonts downloaded
   from the `brand-fonts` bucket with the service role. Missing fonts = variant `error` with a clear message.
   Build one transparent caption track with the ffmpeg concat demuxer (stills with durations, blanks
   between cues, style B animation frames as 1-frame entries) and overlay it once.
6. ffmpeg: per item trim with handles (accurate seek), scale + centre-crop to 540x960 (cover), timeline
   fps, concat video and audio, overlay captions, `loudnorm=I=-14:TP=-1.5:LRA=11`, H.264 CRF 28
   `-preset veryfast`, AAC 96k, `+faststart`. Target < 15 MB per minute.
7. Upload to bucket `previews` at `{job_id}/{variant_id}.mp4` (upsert), set `preview_path`,
   `preview_expires_at = now() + 7 days`, `duration_s`, status `ready`. Progress updates along the way.
8. Housekeeping each run: delete preview objects past `preview_expires_at` and null their path.
Logs: counts and timings only, never transcript text, file names or script.

### Web
Job page gets a **Варианти** section: up to 3 phone-sized players side by side (stack on mobile) with
name, duration, status/progress, "Избери" (sets `selected`, one per job), and actions:
"Направи вариант от избора" (custom from current chosen takes), "Варианти с други дублове" (alt),
"Изтрий". Players use signed URLs (1 hour). Expired previews show "Прегледът е изтекъл" + "Рендерирай пак"
(re-queue). Polls every 10 s while anything is queued/rendering.

### Workflow
`montage.yml` cron becomes every 5 minutes; the cheap pre-check counts queued jobs **or** queued variants
(and stale ones). Renderer runs after the worker in the same job: `npm ci` in `render/`, then
`npx tsx render/main.ts`. A variant stuck in `rendering` for over 2 hours is re-queued.

## v5 phase 0+1: finished Reels without DaVinci (contract: `supabase/migrations/0006_final_render.sql`)

Based on `docs/research/Автоматичен видео едитор за Reels.md` (research, Nov 2026). Engine decision:
**ffmpeg renders preview and final from one timeline JSON**; captions/text stay on the shared canvas
module. Remotion Player for browser editing comes in a later phase.

### Script format ("сценарий") v1
Plain text in the job form (and planner script). Parsed in the web by
`parseScriptDoc(text: string): ScriptDoc` in `web/src/lib/montage/scriptdoc.ts` (pure, also imported by the renderer).
```
---
стил: A            # A | B (caption style), optional
зуум: авто         # авто | не : automatic jump-cut zoom alternation, default авто
---
# Сцена 1: Hook
МИТКО: Колко струва **камера** за един снимачен ден? [зуум]
[текст: 3000 евро?]
[звук: whoosh]
[преход: whip]
# Сцена 2
МИТКО: В snimai.pro я наемаш от колега за **50 евро** на ден.
// бележка за екипа, игнорира се
[пауза 0.4]
МИТКО: Линк в профила. [CTA]
```
Rules:
- Front matter between `---` lines is optional (`ключ: стойност`).
- `# ...` starts a scene (number taken from the heading if present). `// ...` lines are ignored.
- Spoken line: `ИМЕ: текст` (speaker = up to 20 Cyrillic/Latin letters/spaces before the first colon, uppercase) or any other non-empty text line. Long lines are NOT re-split: one spoken line = one take to find.
- `**дума**` inside a spoken line: emphasis (caption highlight is phase 2; now: punch-in zoom at that word).
- Inline tags at the end of a spoken line apply to that line: `[зуум]`, `[CTA]`, `[текст: ...]`.
- Standalone tag lines apply to the boundary **after the previous spoken line** (before the next):
  `[преход: cut|fade|whip|punch]`, `[звук: <name>]` (sfx at the boundary), `[пауза <seconds>]`.
  `[текст: ...]` on its own line attaches to the **next** spoken line.
- Parsed but rendered in later phases: `[музика: старт|спад|стоп|удар]`, `[Б-рол: <ID> <описание>]`.
- Unknown tags are kept in `warnings` (shown in the form), never fail.
- `ScriptDoc = { meta: {style?, zoom: 'авто'|'не'}, lines: Line[], boundaries: Boundary[], warnings: string[] }`
  `Line = { idx, scene, speaker|null, text /* spoken text, tags and ** removed */, emphasis: number[] /* word indices in text */, zoom: boolean, cta: boolean, overlayText: string|null, broll: {id, description}|null, music: string|null }`
  `Boundary = { afterLine /* idx, -1 = before first */, transition: 'cut'|'fade'|'whip'|'punch', sfx: string[], pauseS: number }`
- The web stores `script_doc` and `script_lines = lines.map(l => l.text)` on the job. The worker uses those lines as-is when `script_doc` is set.

### Spoken markers (worker, Python)
Detected in transcripts (normalised, digits or words): `сцена <N>[,] дубъл <M>` (slate), `стоп[,] отново`
(fluff: the take before it in the same clip is penalised, score x0.5), `пазим` within 3 s after a take
(+0.15, capped at 1.0), `не става` within 3 s after a take (score x0.3). Marker words are never part of a take's
text or captions: take spans must not include them and the caption builder skips them. Slate numbers are stored in
`edit_takes` text as-is (no schema change); a take whose clip slate says scene N gets +0.05 when it matches line's scene.

### Timeline v1 (`edit_variants.timeline`, built by `buildTimeline()` in `web/src/lib/montage/timeline.ts`)
```json
{ "version": 1, "fps": 30, "width": 1080, "height": 1920, "durationMs": 28400,
  "video": [ { "id": "v0", "clipId": 12, "srcInMs": 1230, "srcOutMs": 4560, "atMs": 0, "durMs": 3330,
               "scale": 1.0, "punch": [ { "atMs": 900, "durMs": 1200, "scale": 1.12 } ],
               "transitionIn": { "type": "cut", "durMs": 0 } } ],
  "overlays": [ { "kind": "caption", "atMs": 200, "durMs": 1400, "text": "Колко струва", "style": "A" },
                { "kind": "text", "atMs": 0, "durMs": 3330, "text": "3000 евро?", "style": "A" } ],
  "audio": { "voiceGainDb": 0, "sfx": [ { "name": "whoosh", "atMs": 3200, "gainDb": -6 } ], "music": null },
  "grade": { "lut": "snimai-warm" } }
```
- Times in integer ms snapped to 30 fps frames. Video items come from the variant items (take in/out + handles).
- `transitionIn` from the boundary before the line. `fade` = 200 ms crossfade (video `xfade=fade`, audio `acrossfade`), `whip` = 250 ms `xfade=slideleft` plus an automatic `whoosh` sfx at -8 dB if that asset exists and no sfx is set, `punch` = cut where the incoming item starts at scale 1.12, `cut` = 0 ms.
- Jump-cut zoom when `zoom: авто`: items alternate scale 1.00 / 1.08 on consecutive cuts within the same scene; `[зуум]` lines use 1.12 for the whole item; emphasis words add a `punch` (1.12) from the word start to the end of its caption cue (min 600 ms).
- `pauseS` extends the previous item by holding its last frame (video `tpad=stop_mode=clone`) with silence.
- Text overlays (`[текст]`) render with the caption module in the current style, at 30% height (y=576), max 2 lines.
- Short variant never drops a line with `cta`. Hook variant keeps the `cta` line last.
- Grade: the brand LUT marked `is_default` unless the script front matter names another (`лут: <name>`), or none.

### Render (Node renderer, same code path for preview and final)
1. Per clip (once per job, cached on the runner): probe; if HDR (`color_transfer` arib-std-b67 or smpte2084) tonemap to SDR bt709 (`zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`); apply LUT (`lut3d=file=...:interp=tetrahedral`); CFR 30 fps.
2. Render each timeline item as a segment (trim, scale/crop cover to target size, scale/punch via `scale+crop` with `enable` windows), audio voice chain per segment: `highpass=f=80,afftdn=nf=-25,acompressor=threshold=-18dB:ratio=3:attack=5:release=120`.
3. Join: plain concat for cuts; `xfade`/`acrossfade` pairwise only where a transition exists (avoid one giant graph).
4. Overlay the caption+text track (one transparent concat stream as today). Mix sfx (`adelay` + `amix` with `normalize=0`, gains from timeline). Music is phase 2.
5. Loudness: two-pass `loudnorm=I=-14:TP=-1.5:LRA=11:linear=true` then `aresample=48000`.
6. Encode. Preview: 540x960, CRF 28, veryfast, AAC 96k (as today). **Final**: 1080x1920, libx264 High, CRF 18, preset medium, yuv420p, bt709 tags, AAC 192k 48 kHz, `+faststart`.
7. Final upload: Google Drive folder `DRIVE_OUTPUT_FOLDER_ID` (a folder in a **Shared drive** where the service account is Content manager; `supportsAllDrives=true`), file name `YYYY-MM-DD {job title} {variant name}.mp4`. Store file id, `webViewLink`, size; `final_status=ready`.
8. Timings logged per stage (phase 0 benchmark). Logs never contain text, names or script.

### Start now (web)
Vercel serverless function `web/api/dispatch.ts`: POST with the user's Supabase access token; verifies it with Supabase
(`/auth/v1/user`) and that the email is in `allowed_users` (service role read via `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` server env), then calls GitHub `POST /repos/DimitarStoyanov287/snimaipro-social-hub/actions/workflows/montage.yml/dispatches` with `GITHUB_DISPATCH_TOKEN` (fine-grained, Actions read/write on this repo only). Rate limit: max 1 dispatch per 60 s (in-memory best effort + checks for an in-progress run via the GitHub API). The web calls it after creating a job, after "Рендерирай пак", and after requesting a final.
