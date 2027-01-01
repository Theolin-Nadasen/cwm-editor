# Changelog

## 0.3.0 - 2027-01-01

### Audio and rendering
- Output audio is forced to 48 kHz stereo through loudnorm, mux and all intermediate WAVs. `qc` reports `sampleRate` / `sampleRateOk` and fails `ok` when a render is not 48 kHz.
- First-class extras: `hook` (cold open) and `outro` clips, from a master range or an external file, with optional fade. Hooks prepend video and audio, clone transcript words to 0:00 for captions, and shift every edited-time timestamp (overlays, chapters, review, transcript, SEO, sfx) by the hook duration.
- `qc`, `review`, `chapters`, `seo`, `captions-export` and `status` understand extras. `qc` expected duration includes hooks/outros and explains when a file matches only the main edit.
- Added `--from/--to` range rendering to `preview` and `render`; only the requested window is rendered, including overlays, captions, b-roll and audio.
- Render stages skip no-op copies when there is no b-roll, zoom, overlay or caption pass.
- Fixed `summary`/`plan` handling so explicit `sound` values work on every overlay op, omitted sounds default to `none` in plans, and `--silent` / `--silent-overlays` plus `overlay-sounds --on|--off` silence gag sounds without editing JSON.
- `hook --fade` adds a short fade in/out.

### Editing and review loop
- `frame <dir> --at <time> [--full] [--fresh]` grabs one frame with cuts, overlays, captions and extras applied, using an existing render or rendering a tiny window around the moment.
- `cut` / `cut-preview` accept `--snap frame|word|silence`.
- `obs-trim` proposes OBS start/stop-screen cuts from scene changes, speech edges and silence; `--apply` adds them safely from the end backwards.
- `gaps` lists silences, transcript pauses and (with `--freeze`) static screens with word context; `--sheet` writes `out/gaps.jpg`, `--apply` cuts them.
- `transcribe` accepts `--glossary`, `--prompt`, `--device` and `--keep-full`; faster-whisper tries CUDA float16 → int8_float16 → int8 before CPU, logs GPU VRAM and warns on slow CPU fallback. Glossary is saved to `project.glossary`.
- `transcript-fix` replaces words/phrases (`--from/--to` or repeated `--fix "from=to"`), merges split tokens like `A1` + `.2` → `A1.2` and `studio` + `.vivix` + `.ai` → `studio.vivix.ai`, and keeps `transcript.full.json`.
- `captions-export --format srt|vtt [--edited|--master]` and `captions-ignore --from --to [--clear]`.
- `chapters [--write]` and `seo` export YouTube chapters and the house-format SEO text file using final timestamps including hooks; `seo-set` stores title options, description, tags, pinned comment and links on the project.
- `qc`/`review` path resolution handles project-relative, cwd-relative and project-prefixed paths without double-prefixing.
- `status` shows extras, overlay counts, overlay-sound state, glossary, last output sample rate and plan sync; `doctor` adds encoder, GPU/VRAM, cached Whisper models, disk space, outro appender and branding checks.
- Plans can also set `theme`, `format`, `captions`, `overlaySounds` and `extras`; validation checks sounds, positions, colors, icons and overlapping overlay slots.
- MCP server expanded to 43 tools for the new commands.

## 0.2.0 - 2026-11-07

- Vertical and short-form project presets: `vertical`, `tiktok`, `shorts`, `reels`, `square`.
- `cover`, `blur` and `pad` fit modes for mismatched source and output aspect ratios.
- Native 9:16 sources fill the frame with no blur padding.
- Rotation-aware probing, so phone clips stored as landscape with a rotation flag render vertically.
- Portrait caption sizing, card scaling and safe bands clear of the TikTok UI.
- Text overlays use explicit ASS anchors: bottom sits at 85% on portrait and 93% on landscape.
- Avatar, chat, toast and card text are larger on portrait.
- `format` command and `cwmeditor_format` MCP tool.
- B-roll and zoom respect the fit mode; zoom no longer re-applies blur to an already composed frame.
- `qc` and `review` accept a path from the current directory or a project-relative path.
- Vertical smoke test coverage.

## 0.1.0 - 2026-11-07

- First public release: timeline as JSON, ffmpeg renderer, 30 MCP tools.
- Cuts, B-roll, captions, five themes, twelve gag types, zoom punches.
- Voice cleanup, music beds, ducking, beat detection, loudness presets, SFX.
- Edit plans with validate, diff and idempotent apply.
- QC and HTML review sheet.
