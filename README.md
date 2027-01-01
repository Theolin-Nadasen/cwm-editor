<h1 align="center">CwmEditor</h1>

<p align="center"><strong>Local, agent-drivable video editing. Timeline as JSON, ffmpeg as the renderer.</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.3.0-35e0ff.svg" alt="v0.3.0">
  <img src="https://img.shields.io/badge/license-MIT-34d399.svg" alt="MIT">
  <img src="https://img.shields.io/badge/node-%3E%3D20-34d399.svg" alt="Node 20+">
  <img src="https://img.shields.io/badge/render-ffmpeg%20local-ff3ea5.svg" alt="ffmpeg">
</p>

Built for raw recordings — screen captures and talking-head footage — where the work is cutting filler, tightening dead air, dropping B-roll over the boring parts, and putting gags where the joke lands.

Every change is an undoable operation. No accounts, no cloud, no per-minute credits.

![CwmEditor demo](docs/demo.gif)

<img src="docs/gags.png" alt="On-screen gags: keycaps, stamps, checklists and chat threads" width="100%">

## Contents

- [Why CwmEditor](#why-cwmeditor)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Project layout](#project-layout)
- [How the time model works](#how-the-time-model-works)
- [Feature tour](#feature-tour)
  - [Vertical and short-form](#vertical-and-short-form)
  - [Hooks, extras and final timestamps](#hooks-extras-and-final-timestamps)
  - [Captions and transcript fixes](#captions-and-transcript-fixes)
  - [Raw OBS recordings](#raw-obs-recordings)
  - [Audio](#audio)
  - [Gags and overlays](#gags-and-overlays)
  - [Themes](#themes)
  - [Planning the edit](#planning-the-edit)
  - [Agent surface (MCP)](#agent-surface-mcp)
- [Command reference](#command-reference)
- [Roadmap](#roadmap)
- [Speed](#speed)
- [Notes](#notes)
- [Changelog](#changelog)
- [License](#license)

## Why CwmEditor

- **Agent-first.** Every command is a small JSON op, and the same operations are exposed as 43 MCP tools.
- **Fast iteration loop.** Preview in seconds, grab a single frame with `frame --at`, render just a time range with `preview --from --to`.
- **Editorial memory.** Master time and edited time are separate, so adding a cut later never shifts an overlay.
- **Batteries included.** Karaoke captions, 12 gag types, stickers, music ducking, beat sync, loudnorm, hooks/outros, QC and review sheets — all local.
- **Reproducible.** A `plan.json` can describe the whole edit, validate it, diff it and apply it idempotently.

## Requirements

- Node 20 or newer
- ffmpeg and ffprobe with libass. NVENC is used automatically when available.
- Python 3.10+ with Pillow and librosa. `faster-whisper` is optional; without it transcription falls back to `openai-whisper`.

## Install

```bash
git clone https://github.com/Theolin-Nadasen/cwm-editor.git
cd cwm-editor
python -m pip install pillow librosa faster-whisper
node cwmeditor.mjs doctor
```

There are no npm dependencies. `doctor` reports ffmpeg filters, Python packages, encoders, GPU/VRAM, stickers, sounds, beds, disk space and the outro appender, so you know what is missing before you start.

## Quick start

```bash
node cwmeditor.mjs init projects/ep01 --source "D:/recordings/ep01.mp4" --name ep01
node cwmeditor.mjs transcribe projects/ep01 --model base
node cwmeditor.mjs theme projects/ep01 --name clean
node cwmeditor.mjs cut-preview projects/ep01 --from 12.3 --to 14.8
node cwmeditor.mjs cut projects/ep01 --from 12.3 --to 14.8 --label "false start"
node cwmeditor.mjs broll projects/ep01 --from 40 --to 52 --src "broll/code.mp4"
node cwmeditor.mjs meme projects/ep01 --at 75.2 --src "memes/shocked.png" --dur 1.2 --scale 0.35
node cwmeditor.mjs text projects/ep01 --at 80 --text "this is the whole trick"
node cwmeditor.mjs music projects/ep01 --src "beds/neon-100.wav" --gain -10
node cwmeditor.mjs preview projects/ep01
node cwmeditor.mjs render projects/ep01 --outro
node cwmeditor.mjs qc projects/ep01
node cwmeditor.mjs review projects/ep01
```

For quick tests, cut a short excerpt instead of copying the whole recording:

```bash
node cwmeditor.mjs init projects/ep01-short --source "D:/recordings/ep01.mp4" --excerpt 0:30-2:30
```

Open `projects/ep01/out/review.html` to see the contact sheet, transcript, cuts, extras and overlays on one page.

## Project layout

```text
project.json  <- the whole edit
media/        <- master recording
work/         <- intermediate renders
out/          <- previews, finals, review.html, SEO, captions
```

## How the time model works

There are two clocks:

- **Master time** is the original recording.
- **Edited time** is what survives the cuts and extras — it is what you see, and what every command takes.

Cuts, B-roll and overlays are stored in master time internally, so adding a cut later never shifts an overlay. A hook (cold open) sits at `0:00` on the output timeline and shifts every edited-time timestamp by its duration. Transcripts come out of Whisper in master time and are remapped at render.

## Feature tour

### Vertical and short-form

Short-form is a project format, not a separate pipeline:

```bash
node cwmeditor.mjs init projects/short --source "D:/recordings/ep01.mp4" --preset tiktok
```

Presets: `landscape` (1920×1080), `vertical`, `tiktok`, `shorts`, `reels` (all 1080×1920), and `square` (1080×1080). Change an existing project with:

```bash
node cwmeditor.mjs format projects/short --preset tiktok
node cwmeditor.mjs format projects/short --fit pad
```

`fit` controls what happens when source and output aspect ratios differ:

- `cover` crops to fill. Good for footage that already suits the frame.
- `blur` fits the whole source and fills the rest with a blurred copy. Vertical projects default to this, so a 16:9 screen recording keeps the entire screen.
- `pad` adds black bars.

Captions switch to 20-character lines, a smaller portrait font and a 15% bottom margin. Gags scale up on portrait so text stays readable on a phone and sit in a safe band clear of top tabs and the bottom caption/username area. A source that is already vertical fills the frame with no padding. Phone recordings are read through ffprobe rotation metadata, so a file stored as 1920×1080 with a -90 flag is treated as 1080×1920 instead of being blur-padded. Card PNGs are generated at full project resolution and scaled down for previews, so the preview matches the final layout.

### Hooks, extras and final timestamps

A cold open is a first-class extra, not a second mini-project:

```bash
node cwmeditor.mjs hook projects/ep01 --from 273.8 --to 277.8 --label "Cold open"
node cwmeditor.mjs extra projects/ep01 --kind outro --src outro-card.mp4
node cwmeditor.mjs extras projects/ep01
```

The hook is rendered with the active caption theme, its audio is joined to the voice track, and all edited-time timestamps (overlays, chapters, review, transcript, SEO, sfx) include the hook offset. Use `preview --from/--to` for a range render and `frame --at` for a single look:

```bash
node cwmeditor.mjs preview projects/ep01 --from 200 --to 260
node cwmeditor.mjs frame projects/ep01 --at 123.4
```

`qc` expects the total duration including extras, checks that audio is 48 kHz stereo, and `review`/`chapters`/`seo` list the hook and use final timestamps.

### Captions and transcript fixes

Five caption themes, switchable per project:

<img src="docs/themes.png" alt="Five caption themes: neon, clean, punch, terminal, classic" width="100%">

| Name | Look | Best on |
|---|---|---|
| `neon` | White text, dark outline, magenta shadow | Dark footage |
| `clean` | White text on a dark box | Screen recordings, light backgrounds |
| `punch` | Yellow uppercase, heavy black outline | Any background, loudest |
| `terminal` | Monospace green | Code and dev videos |
| `classic` | White with a black outline | Neutral fallback |

```bash
node cwmeditor.mjs theme projects/ep01 --name clean
node cwmeditor.mjs theme-strip projects/ep01 --at 5   # compare all five
```

The strip writes `out/themes/strip.png` plus one PNG per theme. Captions are generated at render resolution, not project resolution, so a half-size preview gets crisp text instead of downscaled text.

Whisper mishears proper nouns more than anything else. Keep a glossary so every transcribe run knows them, then fix the transcript in place:

```bash
node cwmeditor.mjs transcribe projects/ep01 --model small --glossary "Vivix A1.2|Vivix Studio|studio.vivix.ai" --keep-full
node cwmeditor.mjs transcript-fix projects/ep01 --fix "thio=Theo" --fix "pervix=Vivix" --learn
node cwmeditor.mjs captions-export projects/ep01 --format srt
node cwmeditor.mjs captions-ignore projects/ep01 --from 34 --to 121
```

`transcript-fix` also merges tokens split around dots (`A1` + `.2` → `A1.2`, `studio` + `.vivix` + `.ai` → `studio.vivix.ai`) and keeps `transcript.full.json` as the untouched copy. `captions-export` supports SRT/VTT on the edited or master timeline; `captions-ignore` suppresses captions over ranges with burned-in text.

### Raw OBS recordings

```bash
node cwmeditor.mjs obs-trim projects/ep01
node cwmeditor.mjs obs-trim projects/ep01 --apply
node cwmeditor.mjs gaps projects/ep01 --min-gap 1.2 --sheet
```

`obs-trim` looks at the first/last seconds for scene changes, speech edges and silence, then proposes cuts for OBS start/stop screens. `gaps` lists silences and transcript pauses (add `--freeze` for static screens) with surrounding words, saves a contact sheet with `--sheet`, and can cut them with `--apply`.

### Audio

Audio is built separately from video, then muxed, so the same chain applies to every render. Everything is standardised to 48 kHz stereo AAC 192k, and `qc` flags anything else.

**Voice cleanup** runs a high-pass, FFT denoise, de-esser, gentle compression, presence EQ and limiter. Strengths: `light`, `normal`, `strong`. New projects default to `light`.

```bash
node cwmeditor.mjs voice projects/ep01 --on --strength normal
```

**Music beds** auto-loop or trim to the video length, fade in and out, and duck under the voice. Duck profiles: `soft`, `hard`, `off`.

```bash
node cwmeditor.mjs music projects/ep01 --src beds/neon-100.wav --gain -10 --duck soft --fit loop --fade 0.6
```

**Beat sync** detects BPM and beat times with librosa, then snaps zooms, stamps and cards to the nearest beat.

```bash
node cwmeditor.mjs beats projects/ep01 --snap --window 0.3
```

**Loudness presets** set the integrated target and true peak.

```bash
node cwmeditor.mjs loudness projects/ep01 --platform youtube
```

Targets: YouTube, TikTok and Instagram `-14 LUFS`, podcast `-16`, cinema `-23`. Previews are normalised too, so what you hear matches the final.

**Background sounds** are mixed under the voice next to gag sounds, with their own gain:

```bash
node cwmeditor.mjs sounds
node cwmeditor.mjs sfx projects/ep01 --at 12 --sound whoosh --gain -6
node cwmeditor.mjs sfx-remove projects/ep01 --id x1
```

### Gags and overlays

Twelve on-screen gag types plus zoom punches, all driven by the same overlay track:

- **Sticker** — emoji from the local Fluent Emoji set (MIT, 39 in `stickers/`)
- **Bubble** — chat-style popup with an avatar, generated as a PNG card
- **Chat** — thread of up to 5 angled messages that appear one at a time
- **Toast** — achievement card with an icon, drops in from the top
- **Zoom** — punch-in on a moment, applied as its own video pass
- **Keycap** — keycaps for a shortcut, bottom centre
- **Command** — terminal chip with the exact command
- **Stamp** — slam-down stamp with an impact sound
- **Stat** — big number and label
- **Chapter** — part card that slides in from the left
- **Notification** — OS-style card that slides in top right
- **Checklist** — setup list with ticked and pending items
- **Progress** — animated progress bar for installs and waits

Motion presets: **pop** (85% to full in 100ms), **slam** (135% down to full), **slide** (from the left or right), **drop** (toast from the top). Sounds: `pop`, `ding`, `click`, `boom`, `whoosh`, `error`, all synthesised locally by `scripts/make-sfx.mjs`.

```bash
node cwmeditor.mjs sticker projects/ep01 --at 12 --name skull
node cwmeditor.mjs bubble projects/ep01 --at 38 --text "wait what" --icon thinking
node cwmeditor.mjs chat projects/ep01 --at 41 --msgs "wait what|he actually did it|no way"
node cwmeditor.mjs toast projects/ep01 --at 71 --text "It works first try" --icon check
node cwmeditor.mjs zoom projects/ep01 --at 95 --factor 1.3
node cwmeditor.mjs keycap projects/ep01 --at 12 --keys "Ctrl|Shift|P"
node cwmeditor.mjs command projects/ep01 --at 20 --cmd "npm i opencode"
node cwmeditor.mjs stamp projects/ep01 --at 30 --text BROKEN
node cwmeditor.mjs stat projects/ep01 --at 40 --value 42 --label errors
node cwmeditor.mjs chapter projects/ep01 --at 50 --part "PART 2" --title "where it breaks"
node cwmeditor.mjs notification projects/ep01 --at 60 --title "Low disk space" --body "Free up space"
node cwmeditor.mjs checklist projects/ep01 --at 70 --title SETUP --items "install node|clone repo|run it" --done 1,2
node cwmeditor.mjs progress projects/ep01 --at 80 --label installing --dur 3
```

Every gag has a sound: `ding` for toasts, `pop` for bubbles and stickers, `error` for failures. Silence one with `--sound none`, pass `--silent-overlays` to an overlay command, or turn all gag sounds off project-wide with `overlay-sounds <dir> --off`.

#### Persistent HUDs

Add `--until end` to keep a card on screen until the video finishes. That turns checklists, counters and stat cards into HUD elements instead of one-off pops.

```bash
node cwmeditor.mjs stat projects/ep01 --at 5 --until end --value 3 --label retries --pos bottom-left
```

Checklists can tick over time with `--ticks`, which takes `seconds:doneCount` pairs separated by `|`. The card stays put and only the checkmarks change, so it does not re-pop.

```bash
node cwmeditor.mjs checklist projects/ep01 --at 5 --until end \
  --title SETUP --items "install node|clone repo|run it|ship it" \
  --done 1 --ticks "40:2|60:3|80:4"
```

#### Transcript-driven gags

`gag-scan` reads the transcript and proposes beats:

```bash
node cwmeditor.mjs gag-scan projects/ep01
node cwmeditor.mjs gag-scan projects/ep01 --apply --ids 1,3
```

It writes `out/gags.md` and `out/gags.json` with a reason per beat. Defaults: error words get a skull sticker, confusion words get a "wait what" bubble, success words get an achievement toast, and pauses over 2 seconds get a zoom.

Density is enforced (18 seconds minimum between gags, 3 per minute by default). Override with `--min-gap` and `--max-per-min`, or drop a `gags.json` in the project to replace the rules entirely:

```json
{
  "density": { "minGap": 12, "maxPerMinute": 4 },
  "rules": [
    { "match": ["install"], "gag": "sticker:rocket", "dur": 1.4 },
    { "match": ["wait", "what"], "gag": "bubble:wait what", "dur": 2 }
  ]
}
```

### Memes

`meme` takes any image or short clip. `--scale` is a fraction of frame width; `--pos` is `center`, `top`, `bottom`, `top-left`, `top-right`, `bottom-left`, `bottom-right`.

Keep a local library in `memes/`. Tenor's API was shut down in June 2026, and Giphy library content is not licensed for commercial video, so the safe route is your own reaction clips, royalty-free footage, or reactions you generate.

### Planning the edit

The plan is optional. Every tool still works on its own, so an agent can add a single sticker or one sound without touching a plan.

A plan is a JSON file that describes the whole edit in **master time**, split into sections, with a reason on every op. The agent writes it, the validator checks it, the diff shows the impact, then it applies once and tags everything it created.

```bash
node cwmeditor.mjs plan-suggest projects/ep01 --write
node cwmeditor.mjs plan-validate projects/ep01
node cwmeditor.mjs plan-diff projects/ep01
node cwmeditor.mjs plan-apply projects/ep01 --dry-run
node cwmeditor.mjs plan-apply projects/ep01
```

Ops are the same vocabulary as the CLI: `cut`, `broll`, `zoom`, `sticker`, `bubble`, `chat`, `toast`, `text`, `keycap`, `command`, `stamp`, `stat`, `chapter`, `notification`, `checklist`, `progress`.

```json
{
  "version": 1,
  "timebase": "master",
  "profile": "tutorial",
  "intent": "Show the install, then the first agent run",
  "sections": [
    {
      "id": "hook",
      "title": "Hook",
      "start": 0,
      "end": 25,
      "goal": "promise the payoff in the first 15 seconds",
      "ops": [
        { "op": "cut", "from": 12.3, "to": 13.1, "reason": "false start" },
        { "op": "stamp", "at": 24.8, "text": "IT WORKS", "reason": "first success" }
      ]
    }
  ],
  "audio": {
    "voice": { "clean": true, "strength": "light" },
    "music": { "src": "beds/neon-100.wav", "gain": -10, "duck": "soft" },
    "loudness": "youtube",
    "sfx": [{ "at": 12.3, "sound": "whoosh", "gain": -6 }]
  }
}
```

Applying is idempotent: anything the previous plan created is removed first, and manual work is kept. Gag density is a soft signal with generous budgets, and `"density": "off"` disables it entirely.

Overlay sounds in a plan default to `none`: set `"sound": "ding"` on an op to opt in. `plan-apply --silent` (or `--silent-overlays`) ignores every overlay sound for that apply, and `overlay-sounds <dir> --off` silences gag sounds project-wide while leaving voice, music and explicit `sfx` intact. Plans can also set `theme`, `format`, `captions`, `overlaySounds` and `extras`.

`plan-suggest` produces a draft: sections at pause boundaries, silence cuts, chapter cards and gag suggestions.

### Agent surface (MCP)

`mcp/server.mjs` exposes the same operations as 43 MCP tools, including `cwmeditor_status`, `cwmeditor_format`, `cwmeditor_cut`, `cwmeditor_cut_preview`, `cwmeditor_extra`, `cwmeditor_transcript_fix`, `cwmeditor_gaps`, `cwmeditor_obs_trim`, `cwmeditor_frame`, `cwmeditor_chapters`, `cwmeditor_seo`, `cwmeditor_captions_export`, `cwmeditor_preview`, `cwmeditor_render`, `cwmeditor_qc`, `cwmeditor_review`, `cwmeditor_undo`.

Add to `opencode.json`:

```json
{
  "mcp": {
    "cwmeditor": {
      "type": "local",
      "command": ["node", "D:/Documents/cwm-editor/mcp/server.mjs"],
      "enabled": true
    }
  }
}
```

The loop that matters: the agent proposes a cut with `cwmeditor_cut_preview`, you read the removed words, it applies, renders a preview, checks it, then renders final.

## Command reference

All times accept `12.5`, `1:02.5` or `0:01:02.50`. `qc` and `review` accept `--file out/name.mp4` or a path from the current directory.

### Project and timeline

| Command | What it does |
|---|---|
| `init` | Create a project, copy the source into `media/` |
| `format` | Set output size, preset, fps and fit mode |
| `status` | Show timeline, extras, overlays, sounds, sample rate and plan sync |
| `doctor` | Check ffmpeg, Python libs, encoders, GPU, stickers, sounds and beds |
| `undo` | Roll back the last timeline change |
| `ops` | Dump cuts, B-roll, extras and overlays as JSON |
| `cut` | Remove a time range from the master; `--snap frame\|word\|silence` |
| `cut-preview` | Dry run: how much time and exactly which words disappear |
| `uncut` | Restore a cut by id |
| `obs-trim` | Propose (or `--apply`) cuts for OBS start/stop screens |
| `gaps` | Scan silences, pauses and static screens; `--sheet`, `--freeze`, `--apply` |
| `broll` / `broll-remove` / `broll-clear` | Put a clip or image over a video range |
| `meme` | Overlay a meme, GIF or short clip at a moment |
| `zoom` | Punch-in zoom on a moment |
| `hook` / `extra` / `extras` | First-class cold open / outro clips with captions and audio |
| `extras-remove` / `extras-clear` | Remove extra clips |

### Captions and transcripts

| Command | What it does |
|---|---|
| `transcribe` | Word-level transcript; `--glossary`, `--prompt`, `--keep-full`, `--device` |
| `glossary` | Show or set the project's proper-noun glossary |
| `use-transcript` | Point the project at an existing transcript JSON |
| `transcript-fix` | Fix words/phrases and merge split tokens (`A1` + `.2` → `A1.2`) |
| `captions` | Karaoke captions on/off, size |
| `captions-export` | Export sidecar SRT/VTT captions (`--edited` or `--master`) |
| `captions-ignore` | Suppress captions in a range (embedded trailers, burned-in captions) |
| `themes` / `theme` / `theme-strip` | List, switch, or compare caption themes |

### Gags and overlays

| Command | What it does |
|---|---|
| `text` | Text overlay at a moment |
| `sticker` | Place an emoji sticker (skull, exploding-head, melting, fire, robot…) |
| `bubble` | Chat-style popup bubble |
| `chat` | Multi-message chat thread, staggered and angled |
| `toast` | Achievement toast card |
| `keycap` | Keycaps for a shortcut |
| `command` | Terminal chip with the command |
| `stamp` | Slammed stamp, BROKEN / SHIPPED |
| `stat` | Big number with a label |
| `chapter` | Part card that slides in |
| `notification` | OS-style notification |
| `checklist` | Progress checklist card with `--ticks` |
| `progress` | Animated progress bar |
| `gag-scan` | Find gag moments in the transcript and apply them |
| `overlay-remove` | Remove an overlay by id |
| `overlay-sounds` | Project-wide switch for gag sounds (`--on\|--off`) |
| `stickers` / `sounds` | List the sticker and sound libraries |

### Audio

| Command | What it does |
|---|---|
| `music` | Set the bed, gain, ducking, fit and fade |
| `voice` | Voice cleanup chain on or off, with strength |
| `loudness` | Platform loudness preset |
| `beats` | Detect BPM and snap overlays to the beat |
| `sfx` / `sfx-remove` | Place or remove a background sound |

### Plans, render and review

| Command | What it does |
|---|---|
| `plan-suggest` | Draft a plan from the transcript |
| `plan-set` / `plan-show` | Save or inspect `plan.json` |
| `plan-validate` | Check schema, sounds, positions, colors and overlay collisions |
| `plan-diff` | Show what applying would change |
| `plan-apply` | Apply the plan (`--dry-run`, `--silent`) |
| `preview` | Half-resolution fast render; `--from/--to` renders just a range |
| `render` | Final render, optional brand outro; `--from/--to` supported |
| `frame` | One frame at an edited-time moment (`--full`, `--fresh`) |
| `qc` | Black frames, silences, loudness, duration drift, 48 kHz check, extras |
| `review` | Build the HTML review sheet (includes hooks/outros) |
| `chapters` | YouTube chapter list from chapter cards plus hook offset |
| `seo-set` / `seo` | Store metadata and write `out/<name>-seo.txt` |

## Roadmap

CwmEditor 0.3.0 shipped the first big upgrade round — hooks/extras, 48 kHz output, transcript fixes, range previews, OBS helpers, snapping, captions export and SEO/chapter export. The next rounds focus on making the creative layer deeper and the editing loop smarter.

### Priority 1 — Overlay and sticker customization

Make every gag feel like yours instead of a one-size-fits-all preset.

- [ ] **Per-overlay style overrides** — scale, position, rotation, accent color, text color, font, outline, opacity and safe-area nudge on every card type (`--color`, `--text-color`, `--scale`, `--rotate`, `--x`, `--y`)
- [ ] **Motion and timing controls** — per-overlay in/out animation, duration, delay, easing, hold and `--stagger` for chat/checklist items; motion preset selection on every gag, not just some
- [ ] **Card layout presets** — compact, wide, light/dark, minimal and neon variants for stamps, stats, notifications, checklists and progress bars
- [ ] **Sticker customization** — custom sticker packs from a local folder, `stickers/` index generation, size/animation per sticker, tint and outline options, and sticker stack/sequence gags
- [ ] **Rich text and icons** — per-line emphasis, highlighted words, custom icons on any card, emoji labels, and source/attribution lines on quote/meme cards
- [ ] **Overlay collision solver** — detect two gags in the same band and offset, stack or stagger them automatically; surface warnings in `plan-validate` and `review`
- [ ] **Caption-safe lower third slot** — a dedicated CTA/nameplate slot above captions so text never lands on the subtitle line

### Priority 2 — More variety

More ways to react, more sounds to react with, and more reasons to keep the editor open.

- [ ] **New gag types** — arrow callout, magnifier lens, label tag, poll card, comment card, quote card, lower third, recap card, end-screen teaser, confetti burst, sound waveform, code diff card, XP bar and countdown timer
- [ ] **More sticker library** — expand beyond the current 39 emoji into themed packs (reactions, tech, UI, symbols, numbers) with mood tags
- [ ] **More SFX variants** — several takes per pop/boom/whoosh/ding so the same sound does not repeat, plus transition risers and beat-aligned whooshes
- [ ] **Music bed library** — more beds with mood/BPM tags, beat-aligned smart looping and automatic level matching
- [ ] **More caption themes and card skins** — additional caption looks, per-theme card styling, and portrait-specific theme variants
- [ ] **Transition styles** — crossfades, dip-to-color and whip transitions between B-roll slots and chapters, kept optional and fast
- [ ] **Screenshot / freeze-frame card** — freeze the current frame, add a border and caption for recaps and callbacks

### Priority 3 — Smarter editing loop

- [ ] **Auto-zoom / spotlight on cursor and screen changes** for screen recordings, including cursor highlight and click ripple gags
- [ ] **Redaction / blur box** op for API keys, emails and tokens on screen
- [ ] **Project presets** — tutorial, devlog and short bundles of theme + gag rules + audio profile
- [ ] **Batch mode** — run a folder of recordings through one edit profile
- [ ] **Hook scan** — suggest 3 cold-open candidates from transcript + audio energy
- [ ] **One-shot `edit` command** — `init + plan-apply + preview + render + outro` in one reproducible call
- [ ] **Two-pass loudness** and per-section loudness reports (voice vs hook vs outro)
- [ ] **Thumbnail helpers** — frame picker from high-contrast chapters, local Pillow title card template, automatic 1280×720 JPG export/size check
- [ ] **Before/after split-screen card** and short-form repurposing one-liner
- [ ] **`clean` command** for pruning large work intermediates with `--keep-final`
- [ ] **Cached cards and base video** so re-renders only touch the stage that changed

### Recently shipped

- [x] First-class hooks/outros with captions, audio and timestamp offsets
- [x] 48 kHz stereo output enforced and verified by QC
- [x] Plan overlay sounds default to silent with explicit opt-in and `--silent`
- [x] Transcript fixes, glossary, Whisper CUDA fallback and `--keep-full`
- [x] `frame --at`, ranged `preview --from --to`, cut snapping
- [x] OBS trim proposals, gap scan with context and contact sheet
- [x] Caption export/ignore, chapters and SEO export, review extras support
- [x] MCP server expanded to 43 tools

Have a roadmap idea or want to pick something up? Open an issue or check `IDEAS.md` and `IMPROVEMENTS.md` for the longer backlog.

## Speed

- **Single pass.** With no B-roll, image overlays or zooms, cuts, captions and audio are one ffmpeg command. That took an 11-minute video preview from 100 seconds to 54 seconds.
- **No-op stages skip copies.** Base, B-roll, zoom, overlay and caption passes are only invoked when they have work to do.
- **NVENC** is used automatically when ffmpeg supports it. Force x264 with `CWMEDITOR_ENCODER=x264`.
- **Excerpts.** `--excerpt` copies a slice of a long recording for quick tests.
- **Two minutes** of 1080p: about 10 seconds preview, about 19 seconds final.

## Notes

- Everything runs locally. No accounts, no per-minute credits.
- Captions are burned with libass from generated ASS, so they survive cuts and match edited time.
- `render` uses loudnorm to hit -14 LUFS for YouTube; previews are normalised too, so they match the final.
- Audio is standardised to 48 kHz stereo AAC 192k on every output; `qc` flags anything else.
- The outro appender is reused from the CWM pipeline (`add-outro.ps1`); override with `ADD_OUTRO_PS1`.
- `node tests/smoke.mjs` builds synthetic projects and checks render, captions, hooks/extras, plan sounds, transcript fixes, snapping, OBS trim/gaps, chapters/SEO, QC and review.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).

If CwmEditor saves you time, a star helps other people find it.
