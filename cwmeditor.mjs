#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_FORMAT,
  editedDuration,
  extrasBefore,
  formatPreset,
  initProject,
  load,
  mainEditableWindow,
  projectPaths,
  projectSummary,
  resolveMember,
  resolveProjectFile,
  resolveSource,
  save,
  totalDuration,
} from "./src/project.mjs";
import * as ops from "./src/ops.mjs";
import { renderProject } from "./src/render.mjs";
import { transcribe } from "./src/transcribe.mjs";
import { qc } from "./src/qc.mjs";
import { buildReview, latestOutput } from "./src/review.mjs";
import { buildThemeStrip } from "./src/themePreview.mjs";
import { applyGags, scan, writeReport } from "./src/gags.mjs";
import { detectBeats, snapOverlays } from "./src/beats.mjs";
import { applyPlan, loadPlan, planDiff, planSummary, savePlan, suggestPlan, validatePlan } from "./src/plan.mjs";
import { listSfx } from "./src/sfx.mjs";
import { resolveSfx } from "./src/sfx.mjs";
import { THEMES, themeNames } from "./src/themes.mjs";
import { listStickers } from "./src/stickers.mjs";
import { fixTranscript } from "./src/transcriptFix.mjs";
import { snapRange, obsTrim, findGaps, writeGapSheet } from "./src/observe.mjs";
import { buildFrame } from "./src/frame.mjs";
import { chaptersPackage, buildSeo, youtubeTime } from "./src/publish.mjs";
import { captionCues, formatCues } from "./src/captions.mjs";
import { ffmpeg, fmtTime, fwd, parseTime, pickEncoder, probe, round, run } from "./src/util.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const setFlag = (key, value) => {
    if (flags[key] !== undefined) {
      flags[key] = Array.isArray(flags[key]) ? [...flags[key], value] : [flags[key], value];
    } else {
      flags[key] = value;
    }
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    let key = arg.slice(2);
    let inline = null;
    const eq = key.indexOf("=");
    if (eq >= 0) {
      inline = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    if (inline !== null) {
      setFlag(key, inline);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      setFlag(key, true);
    } else {
      setFlag(key, next);
      i += 1;
    }
  }
  return { positional, flags };
}

function listFlag(value) {
  if (value === undefined || value === null || value === false) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => listFlag(entry));
  return [String(value)];
}

function open(dir) {
  const project = load(dir);
  project.__dir = dir;
  ops.withTranscript(project, dir);
  return project;
}

// Render paths are accepted either from the current directory or relative to
// the project (out/name.mp4), which is how every other command refers to files.
function inputPath(dir, file) {
  if (!file) return null;
  return resolveProjectFile(dir, file);
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const HELP = `cwmeditor - timeline as data, ffmpeg as the renderer

  cwmeditor init <dir> --source <file> [--name x] [--preset landscape|vertical|tiktok|shorts|reels|square]
                 [--w 1920 --h 1080 --fps 30] [--fit cover|blur|pad] [--reference]
                 [--excerpt 0:00-2:00]   (cuts a fast copy for quick tests)
  cwmeditor format <dir> [--preset vertical] [--w 1080 --h 1920 --fps 30] [--fit blur]
  cwmeditor status <dir>
  cwmeditor themes
  cwmeditor theme <dir> --name neon|clean|punch|terminal|classic
  cwmeditor theme-strip <dir> [--at 6]   (one frame per theme, tiled)
  cwmeditor transcribe <dir> [--model base|small|medium] [--device auto|cuda|cpu]
                 [--glossary "Vivix A1.2|Vivix Studio|studio.vivix.ai"] [--prompt "..."] [--keep-full]
  cwmeditor glossary <dir> --set "term|term2"   (or print current glossary)
  cwmeditor use-transcript <dir> --file transcript.json
  cwmeditor transcript-fix <dir> --from thio --to Theo | --fix "thio=Theo" [--fix ...] [--no-merge] [--learn]
  cwmeditor hook <dir> --from 273.8 --to 277.8 [--label "Cold open"]   (cold open before the main edit)
  cwmeditor extra <dir> --kind hook|outro [--from 0 --to 4] [--src clip.mp4] [--duration 4] [--label x]
  cwmeditor extras <dir>
  cwmeditor extras-remove <dir> --id e1
  cwmeditor extras-clear <dir> [--kind hook|outro]
  cwmeditor cut <dir> --from 12.3 --to 14.8 [--label filler] [--snap frame|word|silence]
  cwmeditor cut-preview <dir> --from 12.3 --to 14.8 [--snap frame|word|silence]
  cwmeditor uncut <dir> --id c1
  cwmeditor obs-trim <dir> [--apply] [--edge 8] [--threshold 0.25]   (propose OBS start/stop cuts)
  cwmeditor gaps <dir> [--min-gap 1.2] [--freeze] [--sheet] [--apply]   (silences / pauses / static screens)
  cwmeditor broll <dir> --from 4 --to 9 --src clip.mp4 [--src-in 2]
  cwmeditor broll-remove <dir> --id b1
  cwmeditor broll-clear <dir>
  cwmeditor meme <dir> --at 4.2 --src memes/x.gif [--dur 1.2] [--pos center] [--scale 0.4]
  cwmeditor sticker <dir> --at 12 --name skull [--dur 1.4] [--pos center] [--scale 0.16]
  cwmeditor bubble <dir> --at 38 --text "wait what" [--label chat] [--icon thinking] [--sound pop]
  cwmeditor chat <dir> --at 38 --msgs "wait what|no way|he actually did it" [--dur 4]
  cwmeditor keycap <dir> --at 12 --keys "Ctrl|Shift|P"
  cwmeditor command <dir> --at 20 --cmd "npm i opencode"
  cwmeditor stamp <dir> --at 30 --text BROKEN [--color #FF2D95]
  cwmeditor stat <dir> --at 40 --value 42 --label errors
  cwmeditor chapter <dir> --at 50 --part "PART 2" --title "where it breaks"
  cwmeditor notification <dir> --at 60 --title "Low disk space" --body "Free up space"
  cwmeditor checklist <dir> --at 70 --title SETUP --items "install node|clone repo|run it" [--done 1,2] [--ticks "40:2|60:3"] [--until end]
  cwmeditor progress <dir> --at 80 --label installing [--dur 3]

  Add --until end to any timed pop to keep it on screen until the video ends.
  Add --silent-overlays to any overlay command to skip its sound.
  cwmeditor toast <dir> --at 71 --text "It works first try" [--icon check] [--sound ding]
  cwmeditor zoom <dir> --at 95 --dur 0.9 --factor 1.35 [--cx 0.5 --cy 0.5]
  cwmeditor overlay-sounds <dir> --on|--off   (project-wide switch for gag sounds)
  cwmeditor stickers
  cwmeditor gag-scan <dir> [--apply] [--ids 1,3] [--min-gap 18] [--max-per-min 3]
  cwmeditor text <dir> --at 4.2 --text "hello" [--dur 2] [--pos bottom]
  cwmeditor overlay-remove <dir> --id o1
  cwmeditor music <dir> --src bed.mp3 [--gain -10] [--duck soft|hard|off] [--fit loop|trim] [--fade 0.6] | --off
  cwmeditor voice <dir> --on|--off [--strength light|normal|strong]
  cwmeditor loudness <dir> --platform youtube|tiktok|instagram|podcast|cinema
  cwmeditor beats <dir> [--src bed.mp3] [--snap] [--window 0.3]
  cwmeditor sfx <dir> --at 12 --sound whoosh [--gain -6]
  cwmeditor sfx-remove <dir> --id x1
  cwmeditor sounds
  cwmeditor doctor
  cwmeditor plan-suggest <dir> [--write]
  cwmeditor plan-set <dir> --file plan.json
  cwmeditor plan-show <dir>
  cwmeditor plan-validate <dir>
  cwmeditor plan-diff <dir> [--silent]
  cwmeditor plan-apply <dir> [--dry-run] [--silent]
  cwmeditor captions <dir> --on|--off [--style karaoke] [--size 60]
  cwmeditor captions-export <dir> --format srt|vtt [--edited|--master] [--out file]
  cwmeditor captions-ignore <dir> --from 34 --to 121 [--clear]
  cwmeditor preview <dir> [--from 200 --to 260]
  cwmeditor render <dir> [--outro] [--from 0 --to 30]
  cwmeditor frame <dir> --at 123.4 [--full] [--fresh] [--file out/x.mp4] [--out frame.png]
  cwmeditor qc <dir> [--file out/x.mp4]
  cwmeditor review <dir> [--file out/x.mp4] [--hook]
  cwmeditor chapters <dir> [--write]
  cwmeditor seo-set <dir> [--title "..." ...]
  cwmeditor seo <dir> [--no-write]
  cwmeditor undo <dir>
  cwmeditor ops <dir>
`;

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, dir] = positional;
  if (!command || command === "help" || flags.help) {
    process.stdout.write(HELP);
    return;
  }

  if (command === "themes") {
    print(
      Object.fromEntries(
        Object.entries(THEMES).map(([name, theme]) => [name, theme.label]),
      ),
    );
    return;
  }

  if (command === "stickers") {
    print(listStickers());
    return;
  }

  if (command === "sounds") {
    print(listSfx());
    return;
  }

  if (command === "doctor") {
    const repoRoot = path.dirname(fileURLToPath(import.meta.url));
    const report = {
      ffmpeg: null,
      ffprobe: null,
      filters: [],
      python: {},
      stickers: 0,
      stickerNames: [],
      sounds: 0,
      soundNames: [],
      beds: [],
      encoders: {},
      gpu: null,
      whisperModels: [],
      disk: null,
      outroAppender: null,
      branding: [],
      audioDefaults: { sampleRate: 48000, channels: 2 },
    };
    try {
      const { stdout } = await run("ffmpeg", ["-version"]);
      report.ffmpeg = stdout.split("\n")[0];
    } catch {
      report.ffmpeg = null;
    }
    try {
      const { stdout } = await run("ffprobe", ["-version"]);
      report.ffprobe = stdout.split("\n")[0];
    } catch {
      report.ffprobe = null;
    }
    try {
      const { stdout } = await run("ffmpeg", ["-hide_banner", "-filters"]);
      for (const name of ["subtitles", "afftdn", "sidechaincompress", "loudnorm", "alimiter", "equalizer", "deesser"]) {
        if (new RegExp(`\\s${name}\\s`).test(stdout)) report.filters.push(name);
      }
    } catch {
      report.filters = [];
    }
    for (const [name, moduleName] of [["pillow", "PIL"], ["librosa", "librosa"], ["faster-whisper", "faster_whisper"]]) {
      try {
        await run("python", ["-c", `import ${moduleName}`]);
        report.python[name] = true;
      } catch {
        report.python[name] = false;
      }
    }
    report.stickers = listStickers().length;
    report.stickerNames = listStickers();
    report.sounds = listSfx().length;
    report.soundNames = listSfx();
    try {
      report.beds = fs.readdirSync(path.join(repoRoot, "beds")).filter((f) => /\.(wav|mp3|m4a)$/i.test(f));
    } catch {
      report.beds = [];
    }
    try {
      const chosen = await pickEncoder();
      const { stdout } = await run("ffmpeg", ["-hide_banner", "-encoders"]);
      report.encoders = {
        chosen,
        nvenc: /h264_nvenc/.test(stdout),
        libx264: /libx264/.test(stdout),
      };
    } catch {
      report.encoders = { chosen: "unknown", nvenc: false, libx264: false };
    }
    try {
      const { stdout } = await run("nvidia-smi", [
        "--query-gpu=name,driver_version,memory.total,memory.free",
        "--format=csv,noheader",
      ]);
      report.gpu = stdout.trim() || null;
    } catch {
      report.gpu = null;
    }
    const cacheRoots = [
      process.env.HF_HOME ? path.join(process.env.HF_HOME, "hub") : null,
      path.join(os.homedir(), ".cache", "huggingface", "hub"),
      path.join(os.homedir(), ".cache", "whisper"),
    ].filter(Boolean);
    const models = new Set();
    for (const root of cacheRoots) {
      try {
        for (const entry of fs.readdirSync(root)) {
          if (/whisper/i.test(entry)) models.add(entry);
        }
      } catch {
        // Cache directory may not exist.
      }
    }
    report.whisperModels = [...models].sort();
    try {
      const stat = fs.statfsSync(repoRoot);
      report.disk = {
        freeGB: round((stat.bavail * stat.bsize) / 1024 ** 3, 1),
        totalGB: round((stat.blocks * stat.bsize) / 1024 ** 3, 1),
      };
    } catch {
      report.disk = null;
    }
    const appender =
      process.env.ADD_OUTRO_PS1 ??
      "D:\\Documents\\test\\agent area\\heygen\\data\\editing\\add-outro.ps1";
    report.outroAppender = { path: appender, exists: fs.existsSync(appender) };
    for (const file of ["mascot_concept_4_likeness.png"]) {
      report.branding.push({ file, exists: fs.existsSync(path.join(repoRoot, file)) });
    }
    print(report);
    return;
  }

  if (!dir) throw new Error("Missing project directory");

  if (command === "init") {
    const source = flags.source;
    if (!source) throw new Error("init needs --source <file>");
    const preset = formatPreset(flags.preset);
    const absolute = path.resolve(source);
    if (!fs.existsSync(absolute)) throw new Error(`Source not found: ${absolute}`);
    const info = await probe(absolute);
    const paths = projectPaths(dir);
    fs.mkdirSync(paths.media, { recursive: true });
    let rel = absolute;
    let duration = info.duration;
    if (!flags.reference) {
      const ext = path.extname(absolute);
      const target = path.join(paths.media, `master${ext}`);
      if (flags.excerpt) {
        const [rawStart, rawEnd] = String(flags.excerpt).split("-");
        const start = parseTime(rawStart);
        const end = rawEnd ? parseTime(rawEnd) : info.duration;
        duration = Math.max(0.1, end - start);
        await ffmpeg([
          "-ss", String(start),
          "-t", String(duration),
          "-i", fwd(absolute),
          "-c", "copy",
          "-avoid_negative_ts", "make_zero",
          fwd(target),
        ]);
      } else if (path.resolve(target) !== absolute) {
        fs.copyFileSync(absolute, target);
      }
      rel = path.relative(paths.root, target).replace(/\\/g, "/");
    }
    const project = initProject({
      name: flags.name ?? path.basename(path.resolve(dir)),
      source: rel,
      format: {
        w: Number(flags.w ?? preset?.w ?? DEFAULT_FORMAT.w),
        h: Number(flags.h ?? preset?.h ?? DEFAULT_FORMAT.h),
        fps: Number(flags.fps ?? DEFAULT_FORMAT.fps),
        fit: flags.fit ?? preset?.fit ?? DEFAULT_FORMAT.fit,
      },
      duration: info.duration,
      hasVideo: info.hasVideo,
    });
    project.master.duration = duration;
    save(dir, project);
    print({ ok: true, dir: paths.root, ...projectSummary(project), source: rel });
    return;
  }

  const project = open(dir);
  const silentOverlays = Boolean(flags["silent-overlays"] || flags.silent);
  const overlaySound = (fallback) => flags.sound ?? (silentOverlays ? "none" : fallback);

  if (flags.until === "end" && flags.at !== undefined) {
    const windowInfo = mainEditableWindow(project);
    flags.dur = Math.max(0.3, windowInfo.end - parseTime(flags.at));
  }

  switch (command) {
    case "status": {
      const overlayCounts = {};
      for (const overlay of project.overlays) {
        overlayCounts[overlay.kind] = (overlayCounts[overlay.kind] ?? 0) + 1;
      }
      const plan = loadPlan(dir);
      let planStatus = null;
      if (plan) {
        const planOps = (plan.sections ?? []).flatMap((section) => section.ops ?? []);
        const planCuts = planOps.filter((op) => op.op === "cut").length;
        const planOther = planOps.length - planCuts;
        const taggedCuts = project.cuts.filter((cut) => cut.source === "plan").length;
        const taggedOverlays = project.overlays.filter((overlay) => overlay.plan).length + project.broll.filter((b) => b.plan).length;
        const taggedExtras = (project.extras ?? []).filter((extra) => extra.source === "plan").length;
        planStatus = {
          file: "plan.json",
          planOps: planOps.length,
          appliedOps: taggedCuts + taggedOverlays + taggedExtras,
          inSync: taggedCuts === planCuts && taggedOverlays + taggedExtras === planOther,
        };
      }
      let outputSampleRate = null;
      let outputFile = null;
      try {
        const latest = latestOutput(dir);
        if (latest) {
          outputFile = latest;
          const latestInfo = await probe(latest);
          outputSampleRate = latestInfo.audioSampleRate;
        }
      } catch {
        outputSampleRate = null;
      }
      let transcriptWords = 0;
      try {
        transcriptWords = ops.transcriptWords(project).length;
      } catch {
        transcriptWords = 0;
      }
      print({
        ...projectSummary(project),
        theme: project.theme ?? "neon",
        overlayCounts,
        brollSlots: ops.brollSummary(project),
        overlays: ops.overlaySummary(project),
        extras: ops.extrasSummary(project),
        overlaySounds: project.overlaySounds !== false,
        glossary: project.glossary ?? [],
        transcriptWords,
        lastOutput: outputFile,
        outputSampleRate,
        plan: planStatus,
        history: (project.history ?? []).length,
      });
      break;
    }

    case "format": {
      if (!flags.preset && flags.w === undefined && flags.h === undefined && flags.fps === undefined && flags.fit === undefined) {
        print({ ok: true, ...project.format });
        break;
      }
      const preset = formatPreset(flags.preset);
      const result = ops.setFormat(project, {
        w: flags.w ?? preset?.w,
        h: flags.h ?? preset?.h,
        fps: flags.fps,
        fit: flags.fit ?? preset?.fit,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "theme": {
      const name = flags.name ?? positional[2];
      if (!name) throw new Error(`theme needs a name. Available: ${themeNames().join(", ")}`);
      const result = ops.setTheme(project, name);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "theme-strip": {
      const at = flags.at ?? 6;
      const result = await buildThemeStrip(dir, project, Number(at));
      print({ ok: true, ...result });
      break;
    }

    case "transcribe": {
      const result = await transcribe(dir, project, {
        model: flags.model ?? "base",
        device: flags.device ?? "auto",
        prompt: listFlag(flags.prompt).join(", "),
        glossary: listFlag(flags.glossary).join("|"),
        language: flags.language ?? "en",
        keepFull: Boolean(flags["keep-full"]),
      });
      print({ ok: true, ...result });
      break;
    }

    case "glossary": {
      if (flags.set !== undefined) {
        const result = ops.setGlossary(project, listFlag(flags.set).join("|"));
        save(dir, project);
        print({ ok: true, ...result });
      } else {
        print({ ok: true, glossary: project.glossary ?? [] });
      }
      break;
    }

    case "use-transcript": {
      if (!flags.file) throw new Error("use-transcript needs --file transcript.json");
      const absolute = resolveProjectFile(dir, flags.file);
      if (!fs.existsSync(absolute)) throw new Error(`Transcript not found: ${absolute}`);
      project.transcript = path.relative(path.resolve(dir), absolute).replace(/\\/g, "/");
      save(dir, project);
      print({ ok: true, transcript: project.transcript });
      break;
    }

    case "transcript-fix": {
      const replacements = [];
      if (flags.from !== undefined || flags.to !== undefined) {
        if (flags.from === undefined || flags.to === undefined) {
          throw new Error("transcript-fix needs both --from and --to");
        }
        replacements.push({ from: flags.from, to: flags.to });
      }
      for (const entry of listFlag(flags.fix)) {
        const index = entry.includes("=>") ? entry.indexOf("=>") : entry.indexOf("=");
        if (index <= 0) throw new Error(`Bad --fix "${entry}". Use --fix "from=to" or --fix "from=>to".`);
        const from = entry.slice(0, index).trim();
        const to = entry.slice(index + (entry[index] === "=" && entry[index + 1] === ">" ? 2 : 1)).trim();
        replacements.push({ from, to });
      }
      if (!replacements.length && flags.merge === false) {
        throw new Error("transcript-fix needs --from/--to or --fix, unless token merging is on.");
      }
      const result = fixTranscript(dir, project, {
        replacements,
        merge: flags["no-merge"] ? false : true,
        file: flags.file,
      });
      if (flags.learn && replacements.length) {
        const terms = [...new Set([...(project.glossary ?? []), ...replacements.map((r) => r.to).filter(Boolean)])];
        ops.setGlossary(project, terms);
        save(dir, project);
      }
      print({ ok: true, ...result, glossary: project.glossary ?? [] });
      break;
    }

    case "hook": {
      if (!flags.from && !flags.src) throw new Error("hook needs --from and --to (master time), or --src clip.mp4");
      let duration = flags.duration;
      let from = flags.from;
      let to = flags.to;
      if (flags.src && duration === undefined && !(from !== undefined && to !== undefined)) {
        const source = resolveSource(dir, flags.src);
        const info = await probe(source);
        const start = from !== undefined ? parseTime(from) : 0;
        duration = Math.max(0.05, info.duration - start);
        to = start + duration;
      }
      const result = ops.addExtra(project, {
        kind: "hook",
        from,
        to,
        src: flags.src ?? null,
        duration,
        label: flags.label ?? "Cold open",
      });
      if (flags.fade) {
        const extra = project.extras.find((entry) => entry.id === result.id);
        if (extra) extra.fade = Number(flags.fade === true ? 0.2 : flags.fade);
      }
      save(dir, project);
      print({
        ok: true,
        ...result,
        hookDuration: round(extrasBefore(project), 2),
        duration: round(editedDuration(project), 2),
        totalDuration: round(totalDuration(project), 2),
      });
      break;
    }

    case "extra": {
      const kind = String(flags.kind ?? "outro").toLowerCase();
      let duration = flags.duration;
      let from = flags.from;
      let to = flags.to;
      if (flags.src && duration === undefined && !(from !== undefined && to !== undefined)) {
        const source = resolveSource(dir, flags.src);
        const info = await probe(source);
        const start = from !== undefined ? parseTime(from) : 0;
        duration = Math.max(0.05, info.duration - start);
        to = start + duration;
      }
      const result = ops.addExtra(project, {
        kind,
        from,
        to,
        src: flags.src ?? null,
        duration,
        label: flags.label ?? (kind === "hook" ? "Cold open" : "Outro"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "extras": {
      print({
        ok: true,
        hookDuration: round(extrasBefore(project), 2),
        totalDuration: round(totalDuration(project), 2),
        extras: ops.extrasSummary(project),
      });
      break;
    }

    case "extras-remove": {
      const result = ops.removeExtra(project, flags.id);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "extras-clear": {
      const result = ops.clearExtras(project, flags.kind ?? null);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "cut": {
      let from = flags.from;
      let to = flags.to;
      let snapInfo = null;
      if (flags.snap) {
        const snapped = await snapRange(dir, project, { from, to, snap: flags.snap });
        from = snapped.from;
        to = snapped.to;
        snapInfo = snapped;
      }
      const result = ops.addCut(project, {
        from,
        to,
        label: flags.label ?? "cut",
      });
      save(dir, project);
      print({
        ok: true,
        ...result,
        ...(snapInfo ? { snap: snapInfo } : {}),
        duration: round(editedDuration(project), 2),
        totalDuration: round(totalDuration(project), 2),
      });
      break;
    }

    case "cut-preview": {
      let from = flags.from;
      let to = flags.to;
      let snapInfo = null;
      if (flags.snap) {
        const snapped = await snapRange(dir, project, { from, to, snap: flags.snap });
        from = snapped.from;
        to = snapped.to;
        snapInfo = snapped;
      }
      print({ ok: true, ...ops.previewCut(project, { from, to }), ...(snapInfo ? { snap: snapInfo } : {}) });
      break;
    }

    case "obs-trim": {
      const result = await obsTrim(dir, project, {
        edge: flags.edge,
        sceneThreshold: flags.threshold,
        apply: Boolean(flags.apply),
      });
      if (flags.apply) save(dir, project);
      print({ ok: true, ...result, ...(flags.apply ? { duration: round(editedDuration(project), 2) } : {}) });
      break;
    }

    case "gaps": {
      const result = await findGaps(dir, project, {
        minGap: Number(flags["min-gap"] ?? 1.2),
        noise: flags.noise ?? "-45dB",
        freeze: Boolean(flags.freeze),
      });
      let sheet = null;
      if (flags.sheet) {
        try {
          sheet = await writeGapSheet(dir, project, result.gaps);
        } catch (error) {
          sheet = null;
          result.sheetError = error.message;
        }
      }
      let applied = [];
      if (flags.apply && result.gaps.length) {
        for (const gap of [...result.gaps].sort((a, b) => b.from - a.from)) {
          const cut = ops.addCut(project, {
            from: gap.from,
            to: gap.to,
            label: `gap ${gap.duration}s`,
          });
          applied.push({ ...gap, id: cut.id });
        }
        save(dir, project);
      }
      print({
        ok: true,
        ...result,
        ...(sheet ? { sheet } : {}),
        ...(flags.apply ? { applied, duration: round(editedDuration(project), 2) } : {}),
      });
      break;
    }

    case "overlay-sounds": {
      if (!flags.on && !flags.off) {
        print({ ok: true, overlaySounds: project.overlaySounds !== false });
        break;
      }
      const result = ops.setOverlaySounds(project, { enabled: flags.off ? false : true });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "uncut": {
      const result = ops.removeCut(project, flags.id);
      save(dir, project);
      print({ ok: true, ...result, duration: round(editedDuration(project), 2) });
      break;
    }

    case "broll": {
      const result = ops.addBroll(project, {
        from: flags.from,
        to: flags.to,
        src: flags.src,
        srcIn: flags["src-in"] ?? 0,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "broll-remove": {
      const result = ops.removeBroll(project, flags.id);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "broll-clear": {
      const result = ops.clearBroll(project);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "meme": {
      const result = ops.addMeme(project, {
        at: flags.at,
        src: flags.src,
        dur: flags.dur ?? 1.2,
        pos: flags.pos ?? "center",
        scale: flags.scale ?? 0.4,
        style: flags.style ?? "pop",
        sound: flags.sound ?? (silentOverlays ? "none" : null),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "sticker": {
      const result = ops.addSticker(project, {
        name: flags.name ?? flags.sticker,
        at: flags.at,
        dur: flags.dur ?? 1.4,
        pos: flags.pos ?? "center",
        scale: flags.scale ?? 0.2,
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "bubble": {
      const result = ops.addBubble(project, {
        text: flags.text,
        at: flags.at,
        dur: flags.dur ?? 2.2,
        pos: flags.pos ?? "bottom-right",
        side: flags.side ?? "left",
        label: flags.label ?? "chat",
        sound: overlaySound("pop"),
        icon: flags.icon ?? "thinking",
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "toast": {
      const result = ops.addToast(project, {
        text: flags.text,
        at: flags.at,
        dur: flags.dur ?? 3,
        pos: flags.pos ?? "top",
        label: flags.label ?? "Achievement unlocked",
        sound: overlaySound("ding"),
        icon: flags.icon ?? "check",
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "chat": {
      const result = ops.addChat(project, {
        messages: flags.msgs ?? flags.text ?? "",
        at: flags.at,
        dur: flags.dur ?? 4,
        pos: flags.pos ?? "bottom-right",
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "keycap": {
      const result = ops.addKeycap(project, {
        keys: flags.keys ?? "Ctrl|Shift|P",
        at: flags.at,
        dur: flags.dur ?? 1.6,
        sound: overlaySound("click"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "command": {
      const result = ops.addCommand(project, {
        command: flags.cmd ?? flags.text ?? "",
        at: flags.at,
        dur: flags.dur ?? 2.6,
        label: flags.label ?? "terminal",
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "stamp": {
      const result = ops.addStamp(project, {
        text: flags.text,
        at: flags.at,
        dur: flags.dur ?? 1.2,
        color: flags.color ?? "#FF2D95",
        angle: flags.angle ?? -8,
        sound: overlaySound("boom"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "stat": {
      const result = ops.addStat(project, {
        value: flags.value,
        label: flags.label ?? "",
        at: flags.at,
        dur: flags.dur ?? 1.8,
        accent: flags.accent ?? "#FF2D95",
        pos: flags.pos ?? "center",
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "chapter": {
      const result = ops.addChapter(project, {
        part: flags.part ?? "PART 2",
        title: flags.title ?? "",
        at: flags.at,
        dur: flags.dur ?? 2.4,
        sound: overlaySound("whoosh"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "notification": {
      const result = ops.addNotification(project, {
        app: flags.app ?? "System",
        title: flags.title ?? "Low disk space",
        body: flags.body ?? "",
        icon: flags.icon ?? "warning",
        at: flags.at,
        dur: flags.dur ?? 2.5,
        sound: overlaySound("ding"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "checklist": {
      const done = String(flags.done ?? "")
        .split(",")
        .map((n) => Number(n.trim()))
        .filter(Boolean);
      const items = String(flags.items ?? "")
        .split("|")
        .map((text, i) => ({ text: text.trim(), done: done.includes(i + 1) }));
      const result = ops.addChecklist(project, {
        title: flags.title ?? "SETUP",
        items,
        ticks: flags.ticks ?? "",
        at: flags.at,
        dur: flags.dur ?? 6,
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "progress": {
      const result = ops.addProgress(project, {
        label: flags.label ?? "installing",
        at: flags.at,
        dur: flags.dur ?? 3,
        frames: flags.frames ?? 5,
        sound: overlaySound("pop"),
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "zoom": {
      const result = ops.addZoom(project, {
        at: flags.at,
        dur: flags.dur ?? 0.9,
        factor: flags.factor ?? 1.35,
        cx: flags.cx ?? 0.5,
        cy: flags.cy ?? 0.5,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "gag-scan": {
      const suggestions = scan(dir, project, {
        minGap: flags["min-gap"],
        maxPerMinute: flags["max-per-min"],
      });
      const report = writeReport(dir, project, suggestions);
      let applied = [];
      if (flags.apply || flags.ids) {
        const ids = flags.ids
          ? String(flags.ids)
              .split(",")
              .map((n) => Number(n.trim()))
              .filter(Boolean)
          : null;
        applied = applyGags(project, suggestions, ids);
        save(dir, project);
      }
      print({ ok: true, count: suggestions.length, suggestions, applied, report });
      break;
    }

    case "text": {
      const result = ops.addText(project, {
        at: flags.at,
        text: flags.text,
        dur: flags.dur ?? 2,
        pos: flags.pos ?? "bottom",
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "overlay-remove": {
      const result = ops.removeOverlay(project, flags.id);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "music": {
      const result = ops.setMusic(project, {
        src: flags.off ? null : flags.src,
        gain: flags.gain ?? -10,
        duck: !flags["no-duck"],
        duckProfile: flags.duck ?? (flags["no-duck"] ? "off" : null),
        fit: flags.fit ?? "loop",
        fade: flags.fade ?? 0.6,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "voice": {
      const result = ops.setVoice(project, {
        enabled: flags.on ? true : flags.off ? false : undefined,
        strength: flags.strength,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "loudness": {
      const result = ops.setLoudness(project, {
        platform: flags.platform,
        lufs: flags.lufs,
        truePeak: flags.tp,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "beats": {
      const src = flags.src
        ? path.resolve(flags.src)
        : project.audio.music
          ? resolveMember(dir, project.audio.music)
          : null;
      if (!src) throw new Error("No music set. Pass --src or set music first.");
      const data = await detectBeats(dir, src);
      let snapped = 0;
      if (flags.snap) {
        snapped = snapOverlays(project, data.beats, Number(flags.window ?? 0.3));
        save(dir, project);
      }
      print({ ok: true, bpm: data.bpm, beats: data.beats.length, duration: data.duration, snapped });
      break;
    }

    case "sfx": {
      const result = ops.addSfx(project, {
        sound: flags.sound,
        at: flags.at,
        gain: flags.gain ?? -6,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "sfx-remove": {
      const result = ops.removeSfx(project, flags.id);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "plan-suggest": {
      const plan = suggestPlan(dir, project, { write: Boolean(flags.write) });
      print({ ok: true, written: Boolean(flags.write), summary: planSummary(plan) });
      break;
    }

    case "plan-set": {
      if (!flags.file) throw new Error("plan-set needs --file plan.json");
      const incoming = JSON.parse(fs.readFileSync(path.resolve(flags.file), "utf8"));
      const validation = validatePlan(dir, project, incoming);
      if (!validation.ok) {
        print({ ok: false, ...validation });
        process.exit(1);
      }
      savePlan(dir, incoming);
      print({ ok: true, ...validation });
      break;
    }

    case "plan-show": {
      const plan = loadPlan(dir);
      print({ ok: true, plan: planSummary(plan) });
      break;
    }

    case "plan-validate": {
      const plan = loadPlan(dir);
      if (!plan) throw new Error("No plan.json. Run: cwmeditor plan-suggest <dir> --write");
      print({ ok: true, ...validatePlan(dir, project, plan) });
      break;
    }

    case "plan-diff": {
      const plan = loadPlan(dir);
      if (!plan) throw new Error("No plan.json");
      print({ ok: true, ...planDiff(dir, project, plan, { silent: silentOverlays }) });
      break;
    }

    case "plan-apply": {
      const plan = loadPlan(dir);
      if (!plan) throw new Error("No plan.json");
      if (flags["dry-run"]) {
        print({ ok: true, dryRun: true, ...planDiff(dir, project, plan, { silent: silentOverlays }) });
      } else {
        const result = applyPlan(dir, project, plan, { silent: silentOverlays });
        print({ ok: true, ...result, duration: round(totalDuration(project), 2) });
      }
      break;
    }

    case "captions": {
      const result = ops.setCaptions(project, {
        enabled: flags.on ? true : flags.off ? false : undefined,
        style: flags.style,
        fontSize: flags.size,
      });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "captions-export": {
      if (!project.transcript) throw new Error("No transcript. Run: cwmeditor transcribe <dir>");
      const transcriptFile = resolveMember(dir, project.transcript);
      if (!fs.existsSync(transcriptFile)) throw new Error(`Transcript not found: ${transcriptFile}`);
      const transcript = JSON.parse(fs.readFileSync(transcriptFile, "utf8"));
      const format = String(flags.format ?? "srt").toLowerCase();
      const master = Boolean(flags.master);
      const cues = captionCues(project, transcript, { edited: !master });
      const out = flags.out
        ? path.resolve(flags.out)
        : path.join(dir, "out", `${project.name}${master ? "-master" : ""}.${format === "vtt" ? "vtt" : "srt"}`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, formatCues(cues, format));
      print({ ok: true, file: out, format, timebase: master ? "master" : "edited", cues: cues.length });
      break;
    }

    case "captions-ignore": {
      if (flags.clear) {
        const result = ops.clearCaptionIgnores(project);
        save(dir, project);
        print({ ok: true, ...result });
        break;
      }
      const result = ops.addCaptionIgnore(project, { from: flags.from, to: flags.to });
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "preview": {
      const result = await renderProject(dir, {
        preview: true,
        from: flags.from ?? null,
        to: flags.to ?? null,
      });
      print({ ok: true, ...result });
      break;
    }

    case "render": {
      const result = await renderProject(dir, {
        preview: false,
        outro: Boolean(flags.outro),
        from: flags.from ?? null,
        to: flags.to ?? null,
      });
      print({ ok: true, ...result });
      break;
    }

    case "frame": {
      const result = await buildFrame(dir, project, {
        at: flags.at,
        full: Boolean(flags.full),
        file: flags.file ?? null,
        fresh: Boolean(flags.fresh || flags.render),
        out: flags.out ?? null,
      });
      print({ ok: true, ...result });
      break;
    }

    case "qc": {
      const file = flags.file ? inputPath(dir, flags.file) : latestOutput(dir);
      if (!file) throw new Error("No render found. Run: cwmeditor render <dir>");
      print({ ok: true, ...(await qc(dir, project, file)) });
      break;
    }

    case "review": {
      const result = await buildReview(dir, project, flags.file ? inputPath(dir, flags.file) : null);
      print({ ok: true, ...result });
      break;
    }

    case "chapters": {
      const result = chaptersPackage(dir, project, { write: Boolean(flags.write) });
      print({ ok: true, ...result });
      break;
    }

    case "seo-set": {
      const patch = {};
      if (flags.title !== undefined) patch.usedTitle = flags.title;
      if (flags["video-title"] !== undefined) patch.videoTitle = flags["video-title"];
      if (flags.series !== undefined) patch.series = flags.series;
      if (flags.tags !== undefined) patch.tags = listFlag(flags.tags).join(",");
      if (flags.hashtags !== undefined) patch.hashtags = listFlag(flags.hashtags).join("|");
      if (flags.links !== undefined) patch.links = listFlag(flags.links).join("|");
      if (flags.pinned !== undefined) patch.pinnedComment = flags.pinned;
      if (flags["outro-line"] !== undefined) patch.outroLine = flags["outro-line"];
      if (flags["title-options"] !== undefined) patch.titleOptions = listFlag(flags["title-options"]).join("|");
      if (flags["title-why"] !== undefined) patch.titleWhy = listFlag(flags["title-why"]).join("|");
      if (flags.description !== undefined) patch.description = flags.description;
      if (flags["description-file"] !== undefined) {
        patch.description = fs.readFileSync(path.resolve(flags["description-file"]), "utf8");
      }
      if (flags.runtime !== undefined) patch.runtime = Number(flags.runtime);
      if (flags.clear) {
        for (const key of ["usedTitle", "videoTitle", "series", "tags", "hashtags", "links", "pinnedComment", "outroLine", "titleOptions", "titleWhy", "description", "runtime"]) {
          patch[key] = null;
        }
      }
      const result = ops.setSeo(project, patch);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    case "seo": {
      const result = buildSeo(dir, project, { write: !flags["no-write"] });
      print({ ok: true, ...result });
      break;
    }

    case "ops": {
      print({
        cuts: project.cuts,
        broll: ops.brollSummary(project),
        extras: ops.extrasSummary(project),
        overlays: ops.overlaySummary(project),
        overlaySounds: project.overlaySounds !== false,
        editedDuration: round(editedDuration(project), 2),
        totalDuration: round(totalDuration(project), 2),
        formatted: fmtTime(totalDuration(project)),
      });
      break;
    }

    case "undo": {
      const result = ops.undo(project);
      save(dir, project);
      print({ ok: true, ...result });
      break;
    }

    default:
      throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  }
}

main().catch((error) => {
  process.stderr.write(`\n${error.message}\n`);
  process.exit(1);
});
