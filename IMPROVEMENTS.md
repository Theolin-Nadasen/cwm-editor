# CwmEditor — improvements backlog

> **Update 2027-01-01 — v0.3.0 shipped the Top 10 and most P0/P1 items below:**
> plan `sound` defaults, 48 kHz output, first-class hooks/extras with captions and QC/review offsets,
> transcript-fix/glossary/Whisper GPU fallback, `frame` + ranged `preview`, `obs-trim`/`gaps`,
> cut snapping, captions export/ignore, chapters/SEO export, plan theme/format/extras support,
> enhanced `status`/`doctor`, and smoke coverage. Remaining items (e.g. full plan→project for
> everything, two-pass loudness, smart bed library, redaction/blur op) are still open.

Working doc for upcoming update rounds. Built from the Vivix A1.2 edit
(2026-01-01) plus a wider look at what the editor still lacks. Priorities are
a starting point, not a contract:

- **P0** — bug or blocker that bit us in a real edit, fix first
- **P1** — high value, likely next
- **P2** — useful polish / quality of life
- **P3** — later / bigger bets

Existing parking-lot ideas live in `IDEAS.md` and `PLAN.md` — this file does not
repeat them unless they came up again in practice.

---

## 0. Top 10 if we only do a small update

1. **Honor `sound` for every overlay op when applying a plan** (P0)
2. **Force 48 kHz audio through loudnorm + mux** (P0) — outputs are 96 kHz now
3. **First-class cold open / hook support**, including transcript + captions + QC (P1)
4. **QC and review know about prepended/appended extras** (P1)
5. **`transcript-fix` command + proper-noun prompt for Whisper** (P1)
6. **`frame --at <time>` and `preview --from --to`** for instant visual checks (P1)
7. **`obs-trim` / gap scan** — propose cutting OBS start/stop and loading waits (P1)
8. **Fix `qc --file out/x.mp4` path resolution** (P0)
9. **Cut snapping to frame / silence / word boundaries** (P1)
10. **Auto chapter + SEO text export** using final timestamps incl. hook (P2)

---

## 1. Bugs and friction from the Vivix A1.2 edit (fix first)

### 1.1 Plan apply ignores `sound` on most overlay ops — P0
- `src/plan.mjs` only passes `op.sound` for `sticker`, `bubble`, `chat`, `toast`.
  `chapter`, `stat`, `notification`, `checklist`, `stamp`, `command`, `keycap`,
  `progress` fall through to `ops.add*` defaults (`whoosh`, `pop`, `ding`,
  `boom`, `click`), so a plan that says `"sound": "none"` still gets sounds.
- Workaround used twice now: post-process `project.json` after `plan-apply`.
- Fix: pass `sound: op.sound ?? "none"` for every op that supports sound, and
  add a project-level switch (`"overlaySounds": false`) plus a CLI flag
  (`--silent-overlays` / `plan-apply --silent`) so we never need raw JSON edits.
- Raw JSON edits also bypass `history`/undo — anything we keep doing by hand
  should become a proper op.

### 1.2 Output audio comes out at 96 kHz — P0
- `work/voice.wav` is 48 kHz, but `buildFinalAudio` runs `loudnorm` and writes
  `work/audio.wav` at **192 kHz**. `muxVideoAudio` encodes AAC from that and
  lands at **96 kHz** (probably the encoder's ceiling). Previous
  `nano-banana-3` output has the same issue; `gemini-live-and-lyria` only has
  48 kHz because it was manually remuxed.
- Fix: add `-ar 48000` in `buildFinalAudio` (and/or mux), then assert sample
  rate in QC. Keeps uploaded files standard everywhere.

### 1.3 Cold open / prepend / append clips are manual — P0/P1
- Needed a 4 s hook ("Stand back a little… There, like it?") before the main
  edit. There is no native way to do it, so we created
  `work/hook/` as a second mini-project, rendered it separately, and ffmpeg
  concat'd it in front of preview + final.
- Add first-class extras (see §2.1): `cwmeditor hook <dir> --from 273.8 --to 277.8`
  or `project.intro = { from, to }`. It should:
  - clone the transcript words from that master range to edited time 0
  - burn captions/theme on the hook, include its audio
  - offset every overlay/chapter/timestamp in review/SEO by the hook duration
  - be included in QC's expected duration and `status`
  - support a poster/fade/whoosh choice, default hard cut
- Same mechanism covers outro brand cards and audio inserts.

### 1.4 QC/review don't understand extras or file paths — P0/P1
- `qc` on the hooked final fails `durationOk` (352.33 vs expected 348.41) even
  though the only difference is the 4 s hook. Make expected duration include
  extras and report them separately.
- `qc projects/vivix-a12 --file out/vivix-a12.mp4` resolves to
  `projects/vivix-a12/projects/vivix-a12/out/...` and fails. README says
  `out/name.mp4` works. Try `resolveMember(dir, file)` before
  `path.resolve(file)`, and don't double-prefix when the given path already
  starts with the project dir (`projects/<name>/...`).
- `review.html` was built from `work/main-final.mp4` so overlay timings match;
  on the real final the contact sheet and overlay list are 4 s out of sync.
  Review should accept extras or render the hook as a separate section.

### 1.5 Whisper accuracy + local model ergonomics — P1
- `small` misheard brand terms: *Pervix / Vivex → Vivix*, *obfix → objects*,
  *salon → setup*, *free credit share → free credits here*. Proper nouns are
  the main caption error class on tech videos.
- Add a glossary to transcription (`--prompt` / `--glossary`, or `project.glossary`)
  passed to faster-whisper `initial_prompt` / `hotwords`. E.g. "Vivix A1.2,
  Vivix Studio, studio.vivix.ai, developers.vivix.ai, CWM".
- Add a real `transcript-fix --from X --to Y` command (it's in `IDEAS.md` and
  `PLAN.md` but still not built), plus phrase merge rules for tokens like
  `A1` + `.2` → `A1.2` and `studio` + `.vivix` + `.ai` → one karaoke token.
  We keep rewriting the same 60-line `fix-caption-transcript.mjs` per project.
- `--model medium` on the GTX 1660 SUPER (6 GB) did not fit float32 and
  silently fell back to CPU int8 (still running after 5+ minutes on 15 s of
  audio; had to kill it). Try smaller compute types in order:
  `cuda/float16 → cuda/int8_float16 → cuda/int8 → cpu/int8`, log VRAM, and
  probe with `doctor`. Also warn on slow CPU fallback.
- Add `transcribe --keep-full` and a standard `work/fix-caption-transcript.mjs`
  template so every project gets the same audit trail.

### 1.6 Two-frame-ish duration drift after cuts — P2
- Edited duration is 348.41 s but video renders 348.32 s (about 3 frames over
  5 cuts). 60 fps source → 30 fps output plus `trim` at arbitrary times rounds
  each segment down. Acceptable today, but QC/sync would be cleaner if cut
  points snapped to `1/fps` (or reported expected frame-rounded duration).

### 1.7 Overlay placement on screen recordings — P2
- Top text at `y = 8%` sits on the browser tab strip / page heading in the
  Vivix footage. Still legible thanks to the box, but a `top` safe offset a
  little lower (e.g. 11–12% for landscape) or a `--y` nudge would look better.
- Top-right notifications/checklists cover the studio's right sidebar (fine,
  but a collision flag between adjacent overlays would help). See
  `IDEAS.md` overlay collision solver.
- A sticker at `scale: 0.2` is huge at 1080p in a busy UI; consider per-layout
  default scales or a `--scale` check in preview.

### 1.8 Iteration loop is slower than it needs to be — P1
- To verify 33 overlays we extracted ~70 frames by hand from the preview.
- Add:
  - `cwmeditor frame <dir> --at 123.4 [--full]` — single frame with cuts,
    overlays and captions applied (reads final/preview or renders just that
    frame). Huge speed win for checking placement.
  - `cwmeditor preview <dir> --from 200 --to 260` — render only an edited-time
    range.
  - `cwmeditor snapshots <dir>` — one frame per overlay at its midpoint, tiled
    with labels into `out/overlays-sheet.jpg` (we did this ad hoc).
  - `cwmeditor review --hook` to include the cold open.

---

## 2. High-value features

### 2.1 Extras / hooks / inserts with audio — P1
- Extend the timeline beyond cuts: `extras` array of `{ kind: "hook"|"outro"|"insert",
  from, to, src, at? }` in master time, rendered in order around the main cut.
- Supports clip with own audio (current `broll` mutes source audio and overlays
  on the voice track — different use case).
- `hook-scan`: suggest hook candidates from the transcript + audio energy
  (short imperative lines followed by a visual payoff, e.g. "Stand back a
  little" → lightning burst). Show 3 options with durations; apply one.
- `hook` options: hard cut (default), quick fade in/out, optional low riser.
- Hook automatically gets a `0:00` marker in generated chapters and a note in
  `EDIT.md`.

### 2.2 OBS and screen-recording helpers — P1
- `obs-trim`: auto-detect and propose cuts for OBS start/stop screens (first /
  last seconds show the OBS window). Could use frame-change/template matching,
  or simply audio silence + first/last scene change. Output as `cut-preview`
  suggestions; user/agent confirms.
- `gaps`: list silences / static screens / loading spinners with transcript
  context and contact-sheet thumbnails. We manually inspected frames every
  0.25 s around 73–95 s, 225–239 s, 321–323 s, 384–386 s. A command that prints
  "gap 73.3–94.6, silence, spinner on screen, speech resumes 'Okay, so that
  just took a minute'" would make cut decisions minutes faster.
- Optional auto-cut for silences > N seconds with `--min-gap`, `--keep-pauses`
  and word-boundary safety (already partly in `plan-suggest`; make it
  frame-aware and reviewable).
- Explicit `cut --snap frame|silence|word` and cut-point frame preview.

### 2.3 Captions: export + editing — P1/P2
- Export sidecar captions: `captions-export <dir> --format srt|vtt [--edited|--master]`
  for YouTube CC upload (burned captions are still the default).
- `caption-ignore --from --to` / `captions off --range`: skip transcript words
  in a range where the source already has burned-in captions (we hacked this in
  `nano-banana-3/work/make-caption-transcript.mjs`).
- Auto remove filler words / stutters (`um`, `uh`, repeated starts) optionally
  from captions only, not from audio.
- Better line breaking around URLs, decimals, version numbers (`A1.2`),
  hyphenated names; smart punctuation; case preservation from glossary.
- Caption themes could expose a `caption` safe-area preview and font size per
  layout; karaoke timing already works well.

### 2.4 Audio polish — P2
- Two-pass loudnorm (or one final pass after concat) so hook + main land on
  the same LUFS target: the 4 s hook measured -13.07 LUFS, main -14.0 LUFS,
  combined -13.9 LUFS. Good enough now, but a `loudness --two-pass` mode and
  consistent per-extra normalisation would be cleaner.
- Check/set sample rate everywhere (`-ar 48000`, `doctor` warning).
- Optional `voice` presets and "leave audio untouched" mode already exist;
  document them as a standard profile (`raw` = no cleanup, no music, no SFX,
  no loudnorm) so agents don't have to remember the gemini-style remux dance.
- Per-section loudness report in QC (voice vs hook vs outro).

### 2.5 Render performance and caching — P2
- On a 6 min project the pipeline does base → broll (copy) → zoom (copy) →
  overlays → captions. Even with zero b-roll/zoom it copies huge files
  (`spliced.mp4`, `zoomed.mp4` = 145 MB each). Skip no-op stages.
- Combine overlays + captions into one ffmpeg pass when possible (overlays are
  PNG inputs + ass; fast path already combines cuts+captions when there are no
  image overlays).
- Cache cards/PNGs per overlay id + spec hash; cache base video when cuts
  unchanged; only re-render the stage that changed.
- Show progress / ETA in `render` (stderr lines currently just stage names).

### 2.6 SEO and packaging — P1/P2
- `chapters <dir>`: print YouTube chapter list from `chapter` overlays (plus
  hook offset); `seo <dir>`: write `out/<name>-seo.txt` in the house format
  (titles, description, chapters, tags, pinned comment, compliance checks).
  We hand-built the Vivix and Gemini SEO files from project data.
- Optional treg research hook: pull YouTube search/suggestions for the model
  name and save a brief to `work/seo/` (used for Vivix: brand term has low
  volume, so title bridges "Vivix A1.2" with "Real-Time AI Avatar").
- `thumbnail <dir> --at <time> --text "..."` local Pillow card template as a
  fallback, plus a documented `generate_image` prompt + mascot reference
  workflow and automatic 1280x720 JPG conversion / size check. Keep logo
  stamping programmatic (no logo in prompts).
- Auto-export `EDIT.md` "Outputs" block and chapter timestamps after render.

### 2.7 Shorts / vertical repurposing — P2
- `short <dir> --from 273.8 --to 277.8 --preset tiktok` already mostly works via
  excerpt + format, but a one-liner that cuts a vertical clip from a master
  range with captions and a thumbnail would be useful for the hook action
  clips (lightning burst is a natural Short).

### 2.8 Full plan → reproducible project — P2
- Plan currently covers cuts, ops and some audio, but not `theme`, `format`,
  `captions`, `intro`/extras, loudness details. Add them so `plan.json` is the
  single source of truth and `init + plan-apply` reproduces the edit.
- `plan-validate` should check `sound`, `pos`, `icon`, color, and overlay
  collisions (currently only schema-ish checks).
- One-shot `cwmeditor edit <dir> --plan plan.json --preview --render --outro`:
  the loop is reliable; wrapping it saves command glue and keeps outputs
  consistent.

---

## 3. Editor UX / agent workflow

- **`status`**: show extras/hook/outro, target vs actual duration, theme,
  overlay count by kind, sample rate, and whether plan is in sync with project.
- **`ops --edited`**: dump cuts/overlays in edited time (we computed mappings
  by hand for SEO/chapters).
- **Undo / snapshots**: direct JSON edits bypass history; once `silence-overlays`
  and `transcript-fix` are first-class ops they get undo for free.
- **`doctor`**: add CUDA/VRAM probe, cached Whisper models, ffmpeg version,
  encoder availability, disk space, sample rate info, sticker/sound/bed counts
  with names. Also check outro appender path and branding reference files.
- **Cleanup**: `work/` grows fast (multiple 145 MB intermediates). Add
  `cwmeditor clean <dir> [--keep-final]` and a note in README; keep `work/hook`
  out of the main work stage names or store extras under `extras/`.
- **Error messages**: show the exact command that failed and the resolved path;
  the `qc --file` double-prefix path is the kind of thing a better error line
  would have surfaced immediately.
- **Tests**: extend `tests/smoke.mjs` to cover plan sound none, 48 kHz output,
  hook/extras duration + QC, transcript fix/merging, and Windows path handling.
- **Docs**: README/CHANGELOG should mention OBS raw-recording workflow, silent
  overlays, hook/extras, and the 48 kHz fix once done.

---

## 4. Creative / library additions (beyond `IDEAS.md`)

- **Auto-zoom / spotlight on cursor or screen changes** for screen recordings
  (cursor logger is already parked; simpler: focus box around largest frame
  diff or a manual `zoom --cx/--cy`).
- **Redaction / blur box** op for API keys, emails, and tokens on screen —
  often needed in AI tool demos, currently nothing.
- **Before/after or split-screen card** built in (e.g. source clip vs AI
  output).
- **Pointer highlight** and **click ripple** gags for tutorial footage.
- **Screenshot card** (freeze frame + border + caption) for recaps.
- **Progress/checklist styling presets** per theme (currently readable, but
  dark boxes on dark UIs blend in; a light variant could help).
- **Music bed smart loop** with beat-aligned fade; `beds/` has only one bed
  (`neon-100.wav`) — add a small curated library or mood tags.
- **Auto thumbnail frame picker**: scan a project for the most visually busy /
  high-contrast frame per chapter as thumbnail or Short cover candidates.

---

## 5. Notes from the Vivix A1.2 edit for future agents

- Raw OBS source: check first/last seconds for OBS window frames; cut
  `0 → ~1s` and `~384.5 → end`. User expects this by default on raw OBS files.
- Scene startup waits here were 20 s and 13 s of loading spinner + silence;
  cut them but keep ~1.5–2 s of loaded scene before the next line. Check frames
  at 0.25 s resolution around the cut points to avoid cutting speech or leaving
  a blank panel.
- User likes a 4 s cold-open hook of the single most visual AI action when the
  video has one ("one action to hook the viewer").
- No music, no SFX, no voice cleanup was the chosen audio profile for this
  series; captions theme `clean`.
