import fs from "node:fs";
import path from "node:path";
import {
  editedDuration,
  editedToMaster,
  mainToOutput,
  masterToEdited,
  nextId,
  outputToMain,
  projectPaths,
  resolveMember,
  resolveSource,
  save,
  serializable,
  snapshot,
  totalDuration,
} from "./project.mjs";
import * as ops from "./ops.mjs";
import { scan } from "./gags.mjs";
import { listSfx } from "./sfx.mjs";
import { listStickers } from "./stickers.mjs";
import { themeNames } from "./themes.mjs";
import { round } from "./util.mjs";

export const PLAN_FILE = "plan.json";

const GAG_KINDS = new Set([
  "sticker", "bubble", "chat", "toast", "text", "keycap", "command",
  "stamp", "stat", "chapter", "notification", "checklist", "progress", "zoom",
]);

const REQUIRED = {
  cut: ["from", "to"],
  broll: ["from", "to", "src"],
  zoom: ["at"],
  sticker: ["at", "name"],
  bubble: ["at", "text"],
  chat: ["at", "messages"],
  toast: ["at", "text"],
  text: ["at", "text"],
  keycap: ["at", "keys"],
  command: ["at", "command"],
  stamp: ["at", "text"],
  stat: ["at", "value"],
  chapter: ["at", "title"],
  notification: ["at", "title"],
  checklist: ["at", "items"],
  progress: ["at"],
};

const PROFILES = {
  tutorial: { perMinute: 12, minGap: 2 },
  devlog: { perMinute: 15, minGap: 1.5 },
  short: { perMinute: 20, minGap: 1 },
};

export function planPath(dir) {
  return path.join(dir, PLAN_FILE);
}

export function loadPlan(dir) {
  const file = planPath(dir);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function savePlan(dir, plan) {
  fs.writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 2)}\n`);
}

function allOps(plan) {
  return (plan.sections ?? []).flatMap((section) =>
    (section.ops ?? []).map((op) => ({ ...op, section: section.id ?? section.title })),
  );
}

function insideCut(project, time) {
  return project.cuts.some((cut) => time >= cut.start && time < cut.end);
}

export function validatePlan(dir, project, plan) {
  const errors = [];
  const warnings = [];
  const duration = project.master.duration;

  if (!plan || typeof plan !== "object") {
    return { ok: false, errors: ["Plan is empty"], warnings: [], stats: {} };
  }
  if (plan.version !== 1) errors.push("plan.version must be 1");
  if (plan.timebase !== "master") errors.push('plan.timebase must be "master"');

  const sections = plan.sections ?? [];
  if (!sections.length) errors.push("plan has no sections");

  let cursor = -1;
  for (const [index, section] of sections.entries()) {
    const label = section.id ?? `section ${index + 1}`;
    if (typeof section.start !== "number" || typeof section.end !== "number") {
      errors.push(`${label}: start and end are required numbers`);
      continue;
    }
    if (section.end <= section.start) errors.push(`${label}: end must be after start`);
    if (section.start < 0 || section.end > duration + 0.01) {
      errors.push(`${label}: outside master duration (${duration.toFixed(2)}s)`);
    }
    if (section.start < cursor) warnings.push(`${label}: overlaps the previous section`);
    cursor = Math.max(cursor, section.end);

    for (const [opIndex, op] of (section.ops ?? []).entries()) {
      const where = `${label} op ${opIndex + 1} (${op.op ?? "?"})`;
      const required = REQUIRED[op.op];
      if (!required) {
        errors.push(`${where}: unknown op`);
        continue;
      }
      for (const field of required) {
        if (op[field] === undefined) errors.push(`${where}: missing ${field}`);
      }
      if (op.op === "cut" || op.op === "broll") {
        if (typeof op.from === "number" && typeof op.to === "number" && op.to <= op.from) {
          errors.push(`${where}: to must be after from`);
        }
        if (typeof op.from === "number" && op.from < section.start - 2) {
          warnings.push(`${where}: starts before its section`);
        }
        if (op.op === "broll" && op.src) {
          const file = resolveSource(dir, op.src);
          if (!fs.existsSync(file)) errors.push(`${where}: b-roll not found: ${op.src}`);
        }
      } else if (typeof op.at === "number") {
        if (op.at < 0 || op.at > duration) errors.push(`${where}: at is outside the master duration`);
        if (insideCut(project, op.at)) warnings.push(`${where}: lands inside a cut and will be dropped`);
      }
    }
  }

  const audio = plan.audio ?? {};
  if (audio.music && audio.music.src) {
    const file = resolveSource(dir, audio.music.src);
    if (!fs.existsSync(file)) errors.push(`audio.music: not found: ${audio.music.src}`);
  }
  for (const [index, entry] of (audio.sfx ?? []).entries()) {
    if (typeof entry.at !== "number") errors.push(`audio.sfx ${index + 1}: at is required`);
    if (!entry.sound) errors.push(`audio.sfx ${index + 1}: sound is required`);
    else if (entry.sound !== "none" && !listSfx().includes(entry.sound)) {
      errors.push(`audio.sfx ${index + 1}: unknown sound "${entry.sound}"`);
    }
  }

  if (plan.theme !== undefined && !themeNames().includes(plan.theme)) {
    errors.push(`plan.theme: unknown theme "${plan.theme}" (${themeNames().join(", ")})`);
  }
  if (plan.format?.fit !== undefined && !["cover", "blur", "pad"].includes(plan.format.fit)) {
    errors.push(`plan.format.fit: use cover, blur or pad`);
  }
  for (const [index, extra] of (plan.extras ?? []).entries()) {
    const where = `extras ${index + 1}`;
    if (!["hook", "outro"].includes(extra.kind ?? "hook")) errors.push(`${where}: kind must be hook or outro`);
    if (extra.src) {
      if (!fs.existsSync(resolveSource(dir, extra.src))) errors.push(`${where}: source not found: ${extra.src}`);
      const hasRange = typeof extra.from === "number" && typeof extra.to === "number" && extra.to > extra.from;
      const hasDuration = typeof extra.duration === "number" && extra.duration > 0.05;
      if (!hasRange && !hasDuration) errors.push(`${where}: needs from/to or duration for an external source`);
    } else if (
      typeof extra.from !== "number" ||
      typeof extra.to !== "number" ||
      extra.to <= extra.from ||
      extra.from < 0 ||
      extra.to > duration + 0.01
    ) {
      errors.push(`${where}: needs a valid master range from/to`);
    }
  }

  const sounds = new Set(["none", ...listSfx()]);
  const stickers = new Set(listStickers());
  const positions = new Set(["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"]);
  const coloredOps = new Set(["sticker", "bubble", "chat", "toast", "text", "keycap", "command", "stamp", "stat", "chapter", "notification", "checklist", "progress"]);
  for (const op of allOps(plan)) {
    const where = `op (${op.op}) at ${op.at ?? op.from}`;
    if (coloredOps.has(op.op) && op.sound !== undefined && !sounds.has(op.sound)) {
      errors.push(`${where}: unknown sound "${op.sound}"`);
    }
    if (op.pos !== undefined && !positions.has(op.pos)) {
      errors.push(`${where}: unknown position "${op.pos}"`);
    }
    if (op.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(op.color))) {
      errors.push(`${where}: color must be #RRGGBB`);
    }
    if (op.op === "sticker" && op.name && !stickers.has(op.name) && !fs.existsSync(op.name)) {
      errors.push(`${where}: unknown sticker "${op.name}"`);
    }
    if (op.icon !== undefined && op.icon && !stickers.has(op.icon)) {
      warnings.push(`${where}: unknown icon "${op.icon}"`);
    }
  }

  // Warn when two timed overlays share a layout slot and overlap in time.
  const placed = allOps(plan)
    .filter((op) => GAG_KINDS.has(op.op) && op.op !== "zoom" && typeof op.at === "number")
    .map((op) => ({
      op: op.op,
      at: op.at,
      end: op.at + Number(op.dur ?? 2),
      pos: op.pos ?? defaultPlanPos(op.op),
      section: op.section,
    }))
    .sort((a, b) => a.at - b.at);
  for (let i = 1; i < placed.length; i += 1) {
    for (let j = Math.max(0, i - 3); j < i; j += 1) {
      const a = placed[j];
      const b = placed[i];
      if (a.pos === b.pos && b.at < a.end - 0.05) {
        warnings.push(`${a.op} at ${a.at}s and ${b.op} at ${b.at}s both sit at "${b.pos}" and overlap (${a.section}/${b.section})`);
      }
    }
  }

  // Density is a soft signal, not a gate. Plans can opt out with density: "off".
  const profile = PROFILES[plan.profile ?? "tutorial"] ?? PROFILES.tutorial;
  const gags = plan.density === "off"
    ? []
    : allOps(plan)
        .filter((op) => GAG_KINDS.has(op.op) && !insideCut(project, op.at ?? 0))
        .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  let last = -Infinity;
  for (const gag of gags) {
    if (gag.at - last < profile.minGap) {
      warnings.push(`${gag.op} at ${gag.at}s: closer than ${profile.minGap}s to the previous gag`);
    }
    last = gag.at;
  }
  const minutes = Math.max(1, duration / 60);
  if (gags.length / minutes > profile.perMinute) {
    warnings.push(`${gags.length} gags in ${minutes.toFixed(1)} min exceeds the ${plan.profile ?? "tutorial"} budget of ${profile.perMinute}/min`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      sections: sections.length,
      ops: allOps(plan).length,
      cuts: allOps(plan).filter((op) => op.op === "cut").length,
      gags: gags.length,
      music: audio.music?.src ?? null,
    },
  };
}

function cloneProject(dir, project) {
  const clone = JSON.parse(JSON.stringify(serializable(project)));
  clone.__dir = dir;
  return clone;
}

function tag(project, id, section, opName) {
  const overlay = project.overlays.find((entry) => entry.id === id);
  if (overlay) overlay.plan = { section, op: opName };
}

function defaultPlanPos(op) {
  if (op === "sticker" || op === "text" || op === "stamp") return "center";
  if (op === "keycap" || op === "progress") return "bottom";
  if (op === "command") return "bottom-left";
  if (op === "chapter") return "left";
  if (op === "notification" || op === "checklist") return "top-right";
  if (op === "bubble" || op === "chat") return "bottom-right";
  if (op === "toast") return "top";
  return "center";
}

function durFor(project, op, editedAt) {
  if (op.until === "end") return Math.max(0.3, editedDuration(project) - editedAt);
  return op.dur;
}

export function buildFromPlan(dir, project, plan, { silent = false } = {}) {
  const validation = validatePlan(dir, project, plan);
  if (!validation.ok) {
    const error = new Error(`Plan is invalid:\n${validation.errors.join("\n")}`);
    error.validation = validation;
    throw error;
  }

  const working = cloneProject(dir, project);
  // Plans are idempotent: drop anything the previous plan created, keep manual work.
  working.overlays = working.overlays.filter((overlay) => !overlay.plan);
  working.cuts = working.cuts.filter((cut) => cut.source !== "plan");
  working.extras = (working.extras ?? []).filter((extra) => extra.source !== "plan");
  const opsList = allOps(plan);
  const snd = (op) => (silent ? "none" : op.sound ?? "none");
  let cuts = 0;
  let overlays = 0;
  let sfx = 0;

  if (plan.theme !== undefined) ops.setTheme(working, plan.theme);
  if (plan.format) {
    const preset = plan.format.preset ? formatPresetSafe(plan.format.preset) : null;
    ops.setFormat(working, {
      w: plan.format.w ?? preset?.w,
      h: plan.format.h ?? preset?.h,
      fps: plan.format.fps,
      fit: plan.format.fit ?? preset?.fit,
    });
  }
  if (plan.captions) ops.setCaptions(working, plan.captions);
  if (plan.overlaySounds !== undefined) ops.setOverlaySounds(working, { enabled: plan.overlaySounds !== false });

  // Extras first so every plan time can map onto the output timeline.
  for (const extra of plan.extras ?? []) {
    const result = ops.addExtra(working, {
      kind: extra.kind ?? "hook",
      from: extra.from,
      to: extra.to,
      src: extra.src ?? null,
      duration: extra.duration,
      label: extra.label,
    });
    const entry = working.extras.find((item) => item.id === result.id);
    if (entry) entry.source = "plan";
  }

  // Cuts first, so every overlay time maps through the final edit.
  for (const op of opsList) {
    if (op.op !== "cut") continue;
    working.cuts.push({
      id: nextId(working.cuts, "c"),
      start: round(op.from, 3),
      end: round(op.to, 3),
      label: op.reason ?? "plan",
      source: "plan",
    });
    cuts += 1;
  }
  working.cuts.sort((a, b) => a.start - b.start);

  for (const op of opsList) {
    if (op.op === "cut") continue;
    if (op.op === "broll") {
      const from = mainToOutput(working, masterToEdited(working, op.from));
      const to = mainToOutput(working, masterToEdited(working, op.to));
      const result = ops.addBroll(working, { from, to, src: op.src, srcIn: op.srcIn ?? 0 });
      tag(working, result.id, op.section, "broll");
      overlays += 1;
      continue;
    }

    const editedAt = masterToEdited(working, op.at);
    const outputAt = mainToOutput(working, editedAt);
    const dur = durFor(working, op, editedAt);
    let result;
    switch (op.op) {
      case "zoom":
        result = ops.addZoom(working, { at: outputAt, dur: dur ?? 0.9, factor: op.factor ?? 1.3, cx: op.cx ?? 0.5, cy: op.cy ?? 0.5 });
        break;
      case "sticker":
        result = ops.addSticker(working, { name: op.name, at: outputAt, dur: dur ?? 1.4, pos: op.pos ?? "center", scale: op.scale ?? 0.2, sound: snd(op) });
        break;
      case "bubble":
        result = ops.addBubble(working, { text: op.text, at: outputAt, dur: dur ?? 2.2, pos: op.pos ?? "bottom-right", label: op.label ?? "chat", sound: snd(op), icon: op.icon ?? "thinking" });
        break;
      case "chat":
        result = ops.addChat(working, { messages: op.messages, at: outputAt, dur: dur ?? 4, pos: op.pos ?? "bottom-right", sound: snd(op) });
        break;
      case "toast":
        result = ops.addToast(working, { text: op.text, at: outputAt, dur: dur ?? 3, pos: op.pos ?? "top", label: op.label ?? "Achievement unlocked", sound: snd(op), icon: op.icon ?? "check" });
        break;
      case "text":
        result = ops.addText(working, { text: op.text, at: outputAt, dur: dur ?? 2, pos: op.pos ?? "bottom" });
        break;
      case "keycap":
        result = ops.addKeycap(working, { keys: op.keys, at: outputAt, dur: dur ?? 1.6, pos: op.pos ?? "bottom", sound: snd(op) });
        break;
      case "command":
        result = ops.addCommand(working, { command: op.command, at: outputAt, dur: dur ?? 2.6, pos: op.pos ?? "bottom-left", label: op.label ?? "terminal", sound: snd(op) });
        break;
      case "stamp":
        result = ops.addStamp(working, { text: op.text, at: outputAt, dur: dur ?? 1.2, pos: op.pos ?? "center", color: op.color ?? "#FF2D95", angle: op.angle ?? -8, sound: snd(op) });
        break;
      case "stat":
        result = ops.addStat(working, { value: op.value, label: op.label ?? "", at: outputAt, dur: dur ?? 1.8, pos: op.pos ?? "center", accent: op.accent ?? "#FF2D95", sound: snd(op) });
        break;
      case "chapter":
        result = ops.addChapter(working, { part: op.part ?? "PART", title: op.title, at: outputAt, dur: dur ?? 2.4, pos: op.pos ?? "left", sound: snd(op) });
        break;
      case "notification":
        result = ops.addNotification(working, { app: op.app ?? "System", title: op.title, body: op.body ?? "", icon: op.icon ?? "warning", at: outputAt, dur: dur ?? 2.5, pos: op.pos ?? "top-right", sound: snd(op) });
        break;
      case "checklist": {
        const ticks = (op.ticks ?? []).map((tick) => ({
          at: mainToOutput(working, masterToEdited(working, tick.at)),
          count: tick.count,
        }));
        result = ops.addChecklist(working, { title: op.title ?? "SETUP", items: op.items, ticks, at: outputAt, dur: dur ?? 6, pos: op.pos ?? "top-right", sound: snd(op) });
        break;
      }
      case "progress":
        result = ops.addProgress(working, { label: op.label ?? "working", at: outputAt, dur: dur ?? 3, pos: op.pos ?? "bottom", frames: op.frames ?? 5, sound: snd(op) });
        break;
      default:
        throw new Error(`Unhandled op ${op.op}`);
    }
    tag(working, result.id, op.section, op.op);
    overlays += 1;
  }

  const audio = plan.audio ?? {};
  if (audio.voice) {
    ops.setVoice(working, { enabled: audio.voice.clean !== false, strength: audio.voice.strength });
  }
  if (audio.music !== undefined) {
    if (audio.music) {
      ops.setMusic(working, {
        src: audio.music.src,
        gain: audio.music.gain ?? -10,
        duck: audio.music.duck !== "off",
        duckProfile: audio.music.duck,
        fit: audio.music.fit ?? "loop",
        fade: audio.music.fade ?? 0.6,
      });
    } else {
      ops.setMusic(working, { src: null });
    }
  }
  if (audio.loudness) ops.setLoudness(working, { platform: audio.loudness });
  for (const entry of audio.sfx ?? []) {
    ops.addSfx(working, {
      sound: entry.sound,
      at: mainToOutput(working, masterToEdited(working, entry.at)),
      gain: entry.gain ?? -6,
    });
    sfx += 1;
  }

  return { working, validation, applied: { cuts, overlays, sfx } };
}

function formatPresetSafe(name) {
  const presets = {
    landscape: { w: 1920, h: 1080, fit: "cover" },
    vertical: { w: 1080, h: 1920, fit: "blur" },
    tiktok: { w: 1080, h: 1920, fit: "blur" },
    shorts: { w: 1080, h: 1920, fit: "blur" },
    reels: { w: 1080, h: 1920, fit: "blur" },
    square: { w: 1080, h: 1080, fit: "blur" },
  };
  return presets[String(name).toLowerCase()] ?? null;
}

export function applyPlan(dir, project, plan, options = {}) {
  const { working, validation, applied } = buildFromPlan(dir, project, plan, options);
  snapshot(project);
  for (const key of Object.keys(project)) delete project[key];
  Object.assign(project, working);
  save(dir, project);
  return { ...applied, warnings: validation.warnings, duration: round(totalDuration(project), 2) };
}

export function planDiff(dir, project, plan, options = {}) {
  const before = {
    duration: round(totalDuration(project), 2),
    cuts: project.cuts.length,
    overlays: project.overlays.length,
    byKind: countKinds(project.overlays),
    music: project.audio.music ?? null,
    voiceClean: Boolean(project.audio.voiceClean),
    lufs: project.audio.targetLufs,
    theme: project.theme ?? "neon",
    overlaySounds: project.overlaySounds !== false,
  };

  const { working, validation, applied } = buildFromPlan(dir, project, plan, options);
  const after = {
    duration: round(totalDuration(working), 2),
    cuts: working.cuts.length,
    overlays: working.overlays.length,
    byKind: countKinds(working.overlays),
    music: working.audio.music ?? null,
    voiceClean: Boolean(working.audio.voiceClean),
    lufs: working.audio.targetLufs,
    theme: working.theme ?? "neon",
    overlaySounds: working.overlaySounds !== false,
  };

  return { before, after, applied, warnings: validation.warnings };
}

function countKinds(overlays) {
  const counts = {};
  for (const overlay of overlays) counts[overlay.kind] = (counts[overlay.kind] ?? 0) + 1;
  return counts;
}

export function suggestPlan(dir, project, { write = false } = {}) {
  const transcriptFile = project.transcript ? resolveMember(dir, project.transcript) : null;
  if (!transcriptFile || !fs.existsSync(transcriptFile)) {
    throw new Error("No transcript. Run: cwmeditor transcribe <dir>");
  }
  const transcript = JSON.parse(fs.readFileSync(transcriptFile, "utf8"));
  const words = (transcript.segments ?? []).flatMap((segment) => segment.words ?? []);
  const duration = project.master.duration;

  const cuts = [];
  const boundaries = [0];
  const first = words[0]?.start ?? 0;
  if (first > 0.8) cuts.push({ op: "cut", from: 0, to: round(first - 0.2, 2), reason: "leading silence" });
  const last = words.at(-1)?.end ?? duration;
  if (duration - last > 1) cuts.push({ op: "cut", from: round(last + 0.3, 2), to: duration, reason: "trailing silence" });

  for (let i = 1; i < words.length; i += 1) {
    const gap = words[i].start - words[i - 1].end;
    if (gap > 2.5) {
      const from = round(words[i - 1].end + 0.3, 2);
      const to = round(words[i].start - 0.3, 2);
      if (to - from > 0.8) cuts.push({ op: "cut", from, to, reason: `${gap.toFixed(1)}s pause` });
      if (words[i].start - boundaries.at(-1) > 25) boundaries.push(round(words[i].start, 2));
    }
  }
  boundaries.push(duration);

  const sections = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    sections.push({
      id: `part-${i + 1}`,
      title: `Part ${i + 1}`,
      start: boundaries[i],
      end: boundaries[i + 1],
      goal: "",
      ops: [],
    });
  }

  const sectionAt = (time) => sections.find((section) => time >= section.start && time < section.end) ?? sections[0];

  for (const cut of cuts) {
    const section = sectionAt(cut.from);
    if (section) section.ops.push(cut);
  }

  for (let i = 1; i < sections.length; i += 1) {
    const section = sections[i];
    section.ops.push({
      op: "chapter",
      at: section.start + 0.2,
      part: `PART ${i + 1}`,
      title: section.title,
      dur: 2.4,
    });
  }

  const gags = scan(dir, project, { minGap: 6, maxPerMinute: 8 });
  for (const gag of gags) {
    const masterAt = editedToMaster(project, outputToMain(project, gag.at));
    const section = sectionAt(masterAt);
    if (!section) continue;
    const payload = gag.payload;
    let op;
    if (gag.kind === "sticker") op = { op: "sticker", at: masterAt, name: payload.name, dur: gag.dur };
    else if (gag.kind === "bubble") op = { op: "bubble", at: masterAt, text: payload.text, dur: gag.dur };
    else if (gag.kind === "toast") op = { op: "toast", at: masterAt, text: payload.text, dur: gag.dur };
    else if (gag.kind === "zoom") op = { op: "zoom", at: masterAt, dur: gag.dur, factor: payload.factor ?? 1.25 };
    if (op) section.ops.push(op);
  }

  const plan = {
    version: 1,
    name: project.name,
    timebase: "master",
    profile: "tutorial",
    intent: "",
    sections,
    audio: {
      voice: { clean: true, strength: project.audio.voiceStrength ?? "light" },
      music: project.audio.music
        ? {
            src: project.audio.music,
            gain: project.audio.musicGainDb ?? -10,
            duck: project.audio.duckProfile ?? "soft",
            fit: project.audio.musicFit ?? "loop",
            fade: project.audio.musicFade ?? 0.6,
          }
        : null,
      loudness: "youtube",
      sfx: project.audio.sfx ?? [],
    },
  };

  if (write) savePlan(dir, plan);
  return plan;
}

export function planSummary(plan) {
  if (!plan) return null;
  return {
    name: plan.name,
    profile: plan.profile,
    intent: plan.intent,
    sections: (plan.sections ?? []).map((section) => ({
      id: section.id,
      title: section.title,
      start: section.start,
      end: section.end,
      ops: (section.ops ?? []).length,
    })),
    audio: plan.audio,
  };
}
