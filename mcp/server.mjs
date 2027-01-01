#!/usr/bin/env node
/**
 * Minimal MCP server for cwmeditor. Newline-delimited JSON-RPC over stdio.
 * Add to opencode.json:
 *   "cwmeditor": { "type": "local", "command": ["node", "D:/Documents/cwmeditor/mcp/server.mjs"] }
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  editedDuration,
  extrasBefore,
  formatPreset,
  load,
  projectSummary,
  resolveMember,
  resolveProjectFile,
  resolveSource,
  save,
  totalDuration,
} from "../src/project.mjs";
import * as ops from "../src/ops.mjs";
import { renderProject } from "../src/render.mjs";
import { transcribe } from "../src/transcribe.mjs";
import { qc } from "../src/qc.mjs";
import { buildReview, latestOutput } from "../src/review.mjs";
import { applyGags, scan, writeReport } from "../src/gags.mjs";
import { applyPlan, loadPlan, planDiff, savePlan, suggestPlan, validatePlan } from "../src/plan.mjs";
import { listSfx } from "../src/sfx.mjs";
import { round, parseTime, probe } from "../src/util.mjs";
import { fixTranscript } from "../src/transcriptFix.mjs";
import { snapRange, obsTrim, findGaps, writeGapSheet } from "../src/observe.mjs";
import { buildFrame } from "../src/frame.mjs";
import { chaptersPackage, buildSeo } from "../src/publish.mjs";
import { captionCues, formatCues } from "../src/captions.mjs";

const SERVER_INFO = { name: "cwmeditor", version: "0.3.0" };

const dirSchema = {
  type: "object",
  properties: { dir: { type: "string", description: "Project directory" } },
  required: ["dir"],
};

const tools = [
  {
    name: "cwmeditor_status",
    description: "Show the project timeline: duration, cuts, b-roll, overlays, captions, music.",
    inputSchema: dirSchema,
    run: ({ dir }) => {
      const p = open(dir);
      const overlayCounts = {};
      for (const overlay of p.overlays) overlayCounts[overlay.kind] = (overlayCounts[overlay.kind] ?? 0) + 1;
      return {
        ...projectSummary(p),
        theme: p.theme ?? "neon",
        overlayCounts,
        broll: ops.brollSummary(p),
        overlays: ops.overlaySummary(p),
        extras: ops.extrasSummary(p),
        overlaySounds: p.overlaySounds !== false,
        glossary: p.glossary ?? [],
        history: (p.history ?? []).length,
      };
    },
  },
  {
    name: "cwmeditor_format",
    description: "Set output size and framing. Presets: landscape, vertical, tiktok, shorts, reels, square. fit: cover crops to fill, blur pads with a blurred background, pad adds black bars.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        preset: { type: "string", enum: ["landscape", "vertical", "tiktok", "shorts", "reels", "square"] },
        w: { type: "number" },
        h: { type: "number" },
        fps: { type: "number" },
        fit: { type: "string", enum: ["cover", "blur", "pad"] },
      },
      required: ["dir"],
    },
    run: ({ dir, preset, w, h, fps, fit }) => {
      const p = open(dir);
      const base = formatPreset(preset);
      const result = ops.setFormat(p, {
        w: w ?? base?.w,
        h: h ?? base?.h,
        fps,
        fit: fit ?? base?.fit,
      });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_transcribe",
    description: "Word-level transcription of the master audio. Uses faster-whisper when installed.",
    inputSchema: {
      ...dirSchema,
      properties: {
        ...dirSchema.properties,
        model: { type: "string" },
        device: { type: "string" },
        glossary: { type: "string", description: "Proper nouns separated by | or , (also saved to project.glossary)" },
        prompt: { type: "string" },
        keepFull: { type: "boolean" },
      },
    },
    run: async ({ dir, model, device, glossary, prompt, keepFull }) => {
      const p = open(dir);
      return transcribe(dir, p, {
        model: model ?? "base",
        device: device ?? "auto",
        glossary: glossary ?? "",
        prompt: prompt ?? "",
        keepFull: Boolean(keepFull),
      });
    },
  },
  {
    name: "cwmeditor_cut_preview",
    description: "Dry run a cut: shows how much time it removes and exactly what words disappear.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        snap: { type: "string", enum: ["frame", "word", "silence"] },
      },
      required: ["dir", "from", "to"],
    },
    run: async ({ dir, from, to, snap }) => {
      const p = open(dir);
      if (!snap) return ops.previewCut(p, { from, to });
      const snapped = await snapRange(dir, p, { from, to, snap });
      return { ...ops.previewCut(p, { from: snapped.from, to: snapped.to }), snap: snapped };
    },
  },
  {
    name: "cwmeditor_cut",
    description: "Remove a time range from the master (filler, mistakes, dead air). Times are what you see, in edited time.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        label: { type: "string" },
        snap: { type: "string", enum: ["frame", "word", "silence"] },
      },
      required: ["dir", "from", "to"],
    },
    run: async ({ dir, from, to, label, snap }) => {
      const p = open(dir);
      let snapInfo = null;
      if (snap) {
        const snapped = await snapRange(dir, p, { from, to, snap });
        from = snapped.from;
        to = snapped.to;
        snapInfo = snapped;
      }
      const result = ops.addCut(p, { from, to, label: label ?? "cut" });
      save(dir, p);
      return {
        ...result,
        ...(snapInfo ? { snap: snapInfo } : {}),
        duration: round(editedDuration(p), 2),
        totalDuration: round(totalDuration(p), 2),
      };
    },
  },
  {
    name: "cwmeditor_uncut",
    description: "Undo a specific cut by id.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, id: { type: "string" } },
      required: ["dir", "id"],
    },
    run: ({ dir, id }) => {
      const p = open(dir);
      const result = ops.removeCut(p, id);
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_broll",
    description: "Put a clip or image over the video for a time range. Voice keeps playing.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        src: { type: "string", description: "Path to clip or image" },
        srcIn: { type: "number", description: "Seconds into the source to start" },
      },
      required: ["dir", "from", "to", "src"],
    },
    run: ({ dir, from, to, src, srcIn }) => {
      const p = open(dir);
      const result = ops.addBroll(p, { from, to, src, srcIn: srcIn ?? 0 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_meme",
    description: "Place a meme, gif, image or short clip on screen at a moment. Styles: pop, plain.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        src: { type: "string" },
        dur: { type: "number" },
        pos: { type: "string", enum: ["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"] },
        scale: { type: "number", description: "0.1 to 1.0 of frame width" },
      },
      required: ["dir", "at", "src"],
    },
    run: ({ dir, at, src, dur, pos, scale }) => {
      const p = open(dir);
      const result = ops.addMeme(p, { at, src, dur: dur ?? 1.2, pos, scale: scale ?? 0.4 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_text",
    description: "Add a text overlay at a moment. Positions: top, center, bottom.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        text: { type: "string" },
        dur: { type: "number" },
        pos: { type: "string", enum: ["top", "center", "bottom"] },
      },
      required: ["dir", "at", "text"],
    },
    run: ({ dir, at, text, dur, pos }) => {
      const p = open(dir);
      const result = ops.addText(p, { at, text, dur: dur ?? 2, pos: pos ?? "bottom" });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_music",
    description: "Set the music bed, gain in dB, and whether it ducks under the voice. Omit src to clear.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        src: { type: "string" },
        gain: { type: "number" },
        duck: { type: "boolean" },
      },
      required: ["dir"],
    },
    run: ({ dir, src, gain, duck }) => {
      const p = open(dir);
      const result = ops.setMusic(p, { src: src ?? null, gain: gain ?? -10, duck: duck ?? true });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_captions",
    description: "Turn karaoke captions on or off, or change size/style.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        enabled: { type: "boolean" },
        style: { type: "string" },
        fontSize: { type: "number" },
      },
      required: ["dir"],
    },
    run: ({ dir, enabled, style, fontSize }) => {
      const p = open(dir);
      const result = ops.setCaptions(p, { enabled, style, fontSize });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_theme",
    description: "Switch caption and title theme. Options: neon, clean, punch, terminal, classic.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, name: { type: "string" } },
      required: ["dir", "name"],
    },
    run: ({ dir, name }) => {
      const p = open(dir);
      const result = ops.setTheme(p, name);
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_sticker",
    description: "Place an emoji sticker at a moment. Names come from cwmeditor_stickers (skull, exploding-head, melting, fire, robot...).",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        name: { type: "string" },
        dur: { type: "number" },
        pos: { type: "string", enum: ["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"] },
        scale: { type: "number", description: "Fraction of frame width" },
      },
      required: ["dir", "at", "name"],
    },
    run: ({ dir, at, name, dur, pos, scale }) => {
      const p = open(dir);
      const result = ops.addSticker(p, { name, at, dur: dur ?? 1.4, pos: pos ?? "center", scale: scale ?? 0.18 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_bubble",
    description: "Chat-style popup bubble for a reaction moment.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        text: { type: "string" },
        dur: { type: "number" },
        pos: { type: "string" },
      },
      required: ["dir", "at", "text"],
    },
    run: ({ dir, at, text, dur, pos }) => {
      const p = open(dir);
      const result = ops.addBubble(p, { text, at, dur: dur ?? 2.2, pos: pos ?? "bottom-right" });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_chat",
    description: "Stacked chat-thread gag: messages appear one at a time, angled, then vanish together.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        messages: { type: "array", items: { type: "string" } },
        dur: { type: "number" },
      },
      required: ["dir", "at", "messages"],
    },
    run: ({ dir, at, messages, dur }) => {
      const p = open(dir);
      const result = ops.addChat(p, { messages, at, dur: dur ?? 4 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_card",
    description: "Add a generated card: keycap, command, stamp, stat, chapter, notification, checklist or progress.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        kind: { type: "string", enum: ["keycap", "command", "stamp", "stat", "chapter", "notification", "checklist", "progress"] },
        at: { type: "string" },
        dur: { type: "number" },
        spec: { type: "object" },
      },
      required: ["dir", "kind", "at"],
    },
    run: ({ dir, kind, at, dur, spec }) => {
      const p = open(dir);
      const payload = { at, dur, ...(spec ?? {}) };
      const map = {
        keycap: ops.addKeycap,
        command: ops.addCommand,
        stamp: ops.addStamp,
        stat: ops.addStat,
        chapter: ops.addChapter,
        notification: ops.addNotification,
        checklist: ops.addChecklist,
        progress: ops.addProgress,
      };
      if (!map[kind]) throw new Error(`Unknown card kind ${kind}`);
      const result = map[kind](p, payload);
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_toast",
    description: "Achievement toast card that drops in from the top.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        text: { type: "string" },
        label: { type: "string" },
        dur: { type: "number" },
      },
      required: ["dir", "at", "text"],
    },
    run: ({ dir, at, text, label, dur }) => {
      const p = open(dir);
      const result = ops.addToast(p, { text, at, dur: dur ?? 3, label: label ?? "Achievement unlocked", pos: "top" });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_zoom",
    description: "Punch-in zoom on a moment.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        dur: { type: "number" },
        factor: { type: "number" },
        cx: { type: "number" },
        cy: { type: "number" },
      },
      required: ["dir", "at"],
    },
    run: ({ dir, at, dur, factor, cx, cy }) => {
      const p = open(dir);
      const result = ops.addZoom(p, { at, dur: dur ?? 0.9, factor: factor ?? 1.3, cx: cx ?? 0.5, cy: cy ?? 0.5 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_gag_scan",
    description: "Scan the transcript and suggest gags: stickers on error words, bubbles on confusion, toasts on success, zooms on long pauses. Apply with apply=true or ids.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        apply: { type: "boolean" },
        ids: { type: "array", items: { type: "number" } },
      },
      required: ["dir"],
    },
    run: ({ dir, apply, ids }) => {
      const p = open(dir);
      const suggestions = scan(dir, p, {});
      const report = writeReport(dir, p, suggestions);
      let applied = [];
      if (apply || ids?.length) {
        applied = applyGags(p, suggestions, ids ?? null);
        save(dir, p);
      }
      return { count: suggestions.length, suggestions, applied, report };
    },
  },
  {
    name: "cwmeditor_sound",
    description: "Place a background sound effect at a moment, independent of any gag.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        sound: { type: "string", description: "ding, pop, error, click, boom, whoosh" },
        gain: { type: "number", description: "dB, default -6" },
      },
      required: ["dir", "at", "sound"],
    },
    run: ({ dir, at, sound, gain }) => {
      const p = open(dir);
      const result = ops.addSfx(p, { sound, at, gain: gain ?? -6 });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_sounds",
    description: "List available sound effects.",
    inputSchema: { type: "object", properties: {} },
    run: () => listSfx(),
  },
  {
    name: "cwmeditor_plan_get",
    description: "Return the current plan.json, or null.",
    inputSchema: dirSchema,
    run: ({ dir }) => loadPlan(dir),
  },
  {
    name: "cwmeditor_plan_set",
    description: "Validate and save a full edit plan. Ops use master time.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, plan: { type: "object" } },
      required: ["dir", "plan"],
    },
    run: ({ dir, plan }) => {
      const p = open(dir);
      const validation = validatePlan(dir, p, plan);
      if (!validation.ok) return { saved: false, ...validation };
      savePlan(dir, plan);
      return { saved: true, ...validation };
    },
  },
  {
    name: "cwmeditor_plan_validate",
    description: "Validate plan.json against the project without saving anything.",
    inputSchema: dirSchema,
    run: ({ dir }) => {
      const p = open(dir);
      const plan = loadPlan(dir);
      if (!plan) throw new Error("No plan.json");
      return validatePlan(dir, p, plan);
    },
  },
  {
    name: "cwmeditor_plan_apply",
    description: "Apply plan.json. dryRun returns the diff without changing the project.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, dryRun: { type: "boolean" }, silent: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, dryRun, silent }) => {
      const p = open(dir);
      const plan = loadPlan(dir);
      if (!plan) throw new Error("No plan.json");
      if (dryRun) return planDiff(dir, p, plan, { silent: Boolean(silent) });
      return applyPlan(dir, p, plan, { silent: Boolean(silent) });
    },
  },
  {
    name: "cwmeditor_plan_suggest",
    description: "Build a draft plan from the transcript: sections, silence cuts, chapters and gags.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, write: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, write }) => {
      const p = open(dir);
      return suggestPlan(dir, p, { write: Boolean(write) });
    },
  },
  {
    name: "cwmeditor_preview",
    description: "Render a fast half-resolution preview. Use from/to to render just an edited-time range.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
      required: ["dir"],
    },
    run: ({ dir, from, to }) => renderProject(dir, { preview: true, from: from ?? null, to: to ?? null }),
  },
  {
    name: "cwmeditor_render",
    description: "Render the final video at project resolution, including hooks/outro extras.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        outro: { type: "boolean" },
        from: { type: "string" },
        to: { type: "string" },
      },
      required: ["dir"],
    },
    run: ({ dir, outro, from, to }) =>
      renderProject(dir, { preview: false, outro: Boolean(outro), from: from ?? null, to: to ?? null }),
  },
  {
    name: "cwmeditor_qc",
    description: "Check a render for black frames, long silences, loudness and duration drift.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, file: { type: "string" } },
      required: ["dir"],
    },
    run: ({ dir, file }) => {
      const p = open(dir);
      const target = file ? resolveProjectFile(dir, file) : latestOutput(dir);
      if (!target) throw new Error("No render found");
      return qc(dir, p, target);
    },
  },
  {
    name: "cwmeditor_review",
    description: "Build a local HTML review sheet: contact sheet, transcript, cuts, extras and overlays.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, file: { type: "string" } },
      required: ["dir"],
    },
    run: ({ dir, file }) => buildReview(dir, open(dir), file ? resolveProjectFile(dir, file) : null),
  },
  {
    name: "cwmeditor_undo",
    description: "Undo the last timeline change.",
    inputSchema: dirSchema,
    run: ({ dir }) => {
      const p = open(dir);
      const result = ops.undo(p);
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_transcript_fix",
    description: "Fix words and phrases in the transcript (proper nouns, punctuation) and merge split tokens like A1 + .2 into A1.2. Keeps transcript.full.json when missing.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        replacements: {
          type: "array",
          items: {
            type: "object",
            properties: { from: { type: "string" }, to: { type: "string" } },
            required: ["from", "to"],
          },
        },
        from: { type: "string" },
        to: { type: "string" },
        merge: { type: "boolean" },
        learn: { type: "boolean" },
      },
      required: ["dir"],
    },
    run: ({ dir, replacements, from, to, merge, learn }) => {
      const p = open(dir);
      const fixes = [...(replacements ?? [])];
      if (from !== undefined && to !== undefined) fixes.push({ from, to });
      const result = fixTranscript(dir, p, { replacements: fixes, merge: merge !== false });
      if (learn && fixes.length) {
        ops.setGlossary(p, [...new Set([...(p.glossary ?? []), ...fixes.map((f) => f.to)])]);
        save(dir, p);
      }
      return result;
    },
  },
  {
    name: "cwmeditor_glossary",
    description: "Get or set the project transcript glossary (proper nouns passed to Whisper).",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, terms: { type: "array", items: { type: "string" } } },
      required: ["dir"],
    },
    run: ({ dir, terms }) => {
      const p = open(dir);
      if (!terms) return { glossary: p.glossary ?? [] };
      const result = ops.setGlossary(p, terms);
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_extra",
    description: "Add a hook (cold open) or outro clip. Uses a master range (from/to) or an external clip (src). Extras are part of the output timeline, and hooks shift all edited-time timestamps.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        kind: { type: "string", enum: ["hook", "outro"] },
        from: { type: "string", description: "Master start (or source start for src)" },
        to: { type: "string", description: "Master end (or source end for src)" },
        src: { type: "string", description: "Optional external clip" },
        duration: { type: "number" },
        label: { type: "string" },
        fade: { type: "number" },
      },
      required: ["dir"],
    },
    run: async ({ dir, kind, from, to, src, duration, label, fade }) => {
      const p = open(dir);
      const extraKind = kind ?? "hook";
      let d = duration;
      let f = from;
      let t = to;
      if (src && d === undefined && !(f !== undefined && t !== undefined)) {
        const source = resolveSource(dir, src);
        const info = await probe(source);
        const start = f !== undefined ? parseTime(f) : 0;
        d = Math.max(0.05, info.duration - start);
        t = start + d;
      }
      const result = ops.addExtra(p, { kind: extraKind, from: f, to: t, src: src ?? null, duration: d, label: label ?? (extraKind === "hook" ? "Cold open" : "Outro") });
      if (fade) {
        const entry = p.extras.find((item) => item.id === result.id);
        if (entry) entry.fade = Number(fade);
      }
      save(dir, p);
      return { ...result, hookDuration: round(extrasBefore(p), 2), totalDuration: round(totalDuration(p), 2) };
    },
  },
  {
    name: "cwmeditor_extras",
    description: "List, remove or clear hooks/outro clips.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        remove: { type: "string", description: "Extra id to remove" },
        clear: { type: "string", enum: ["hook", "outro", "all"] },
      },
      required: ["dir"],
    },
    run: ({ dir, remove, clear }) => {
      const p = open(dir);
      if (remove) {
        const result = ops.removeExtra(p, remove);
        save(dir, p);
        return result;
      }
      if (clear) {
        const result = ops.clearExtras(p, clear === "all" ? null : clear);
        save(dir, p);
        return result;
      }
      return { hookDuration: round(extrasBefore(p), 2), totalDuration: round(totalDuration(p), 2), extras: ops.extrasSummary(p) };
    },
  },
  {
    name: "cwmeditor_overlay_sounds",
    description: "Project-wide switch for gag overlay sounds. Off leaves voice, music and explicit sfx untouched.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, enabled: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, enabled }) => {
      const p = open(dir);
      if (enabled === undefined) return { overlaySounds: p.overlaySounds !== false };
      const result = ops.setOverlaySounds(p, { enabled });
      save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_gaps",
    description: "Scan for silences, transcript pauses and (optionally) static screens. Returns context around each gap and can render a contact sheet or apply cuts.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        minGap: { type: "number" },
        freeze: { type: "boolean" },
        sheet: { type: "boolean" },
        apply: { type: "boolean" },
      },
      required: ["dir"],
    },
    run: async ({ dir, minGap, freeze, sheet, apply }) => {
      const p = open(dir);
      const result = await findGaps(dir, p, { minGap: minGap ?? 1.2, freeze: Boolean(freeze) });
      let sheetFile = null;
      if (sheet) {
        try {
          sheetFile = await writeGapSheet(dir, p, result.gaps);
        } catch {
          sheetFile = null;
        }
      }
      let applied = [];
      if (apply && result.gaps.length) {
        for (const gap of [...result.gaps].sort((a, b) => b.from - a.from)) {
          applied.push({ ...gap, ...ops.addCut(p, { from: gap.from, to: gap.to, label: `gap ${gap.duration}s` }) });
        }
        save(dir, p);
      }
      return { ...result, ...(sheetFile ? { sheet: sheetFile } : {}), ...(apply ? { applied } : {}) };
    },
  },
  {
    name: "cwmeditor_obs_trim",
    description: "Propose cuts for OBS start/stop screens from scene changes, speech edges and silence. Set apply=true to add the cuts.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        apply: { type: "boolean" },
        edge: { type: "number" },
        threshold: { type: "number" },
      },
      required: ["dir"],
    },
    run: async ({ dir, apply, edge, threshold }) => {
      const p = open(dir);
      const result = await obsTrim(dir, p, { apply: Boolean(apply), edge, sceneThreshold: threshold });
      if (apply) save(dir, p);
      return result;
    },
  },
  {
    name: "cwmeditor_frame",
    description: "Grab one frame at an edited-time moment with cuts, overlays, captions and extras applied. Uses an existing render or renders just a tiny window around the moment.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        at: { type: "string" },
        full: { type: "boolean" },
        fresh: { type: "boolean" },
        file: { type: "string" },
      },
      required: ["dir", "at"],
    },
    run: ({ dir, at, full, fresh, file }) =>
      buildFrame(dir, open(dir), { at, full: Boolean(full), fresh: Boolean(fresh), file: file ?? null }),
  },
  {
    name: "cwmeditor_chapters",
    description: "Return YouTube chapters from chapter overlays with hook/outro offsets included.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, write: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, write }) => chaptersPackage(dir, open(dir), { write: Boolean(write) }),
  },
  {
    name: "cwmeditor_seo",
    description: "Write the house-format SEO text file (title options, description with chapters, tags, pinned comment, compliance checks).",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, write: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, write }) => buildSeo(dir, open(dir), { write: write !== false }),
  },
  {
    name: "cwmeditor_captions_export",
    description: "Export sidecar captions as SRT or VTT (edited timeline by default, or master).",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        format: { type: "string", enum: ["srt", "vtt"] },
        master: { type: "boolean" },
      },
      required: ["dir"],
    },
    run: ({ dir, format, master }) => {
      const p = open(dir);
      if (!p.transcript) throw new Error("No transcript");
      const file = resolveMember(dir, p.transcript);
      if (!fs.existsSync(file)) throw new Error(`Transcript not found: ${file}`);
      const transcript = JSON.parse(fs.readFileSync(file, "utf8"));
      const fmt = String(format ?? "srt").toLowerCase();
      const cues = captionCues(p, transcript, { edited: !master });
      const out = path.join(dir, "out", `${p.name}${master ? "-master" : ""}.${fmt === "vtt" ? "vtt" : "srt"}`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, formatCues(cues, fmt));
      return { file: out, format: fmt, cues: cues.length };
    },
  },
  {
    name: "cwmeditor_captions_ignore",
    description: "Suppress captions over a range (e.g. an embedded trailer with burned-in captions), or clear the list.",
    inputSchema: {
      type: "object",
      properties: { dir: { type: "string" }, from: { type: "string" }, to: { type: "string" }, clear: { type: "boolean" } },
      required: ["dir"],
    },
    run: ({ dir, from, to, clear }) => {
      const p = open(dir);
      const result = clear ? ops.clearCaptionIgnores(p) : ops.addCaptionIgnore(p, { from, to });
      save(dir, p);
      return result;
    },
  },
];

function open(dir) {
  if (!dir || !fs.existsSync(dir)) throw new Error(`Project directory not found: ${dir}`);
  const project = load(dir);
  project.__dir = dir;
  ops.withTranscript(project, dir);
  return project;
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function handle(message) {
  const { id, method, params } = message;

  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
  }

  if (method === "notifications/initialized" || method === "notifications/cancelled") return;

  if (method === "ping") {
    return send({ jsonrpc: "2.0", id, result: {} });
  }

  if (method === "tools/list") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      },
    });
  }

  if (method === "tools/call") {
    const tool = tools.find((t) => t.name === params?.name);
    if (!tool) {
      return send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool ${params?.name}` },
      });
    }
    try {
      const result = await tool.run(params?.arguments ?? {});
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] },
      });
    } catch (error) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: error.message }],
        },
      });
    }
  }

  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  handle(message).catch((error) => {
    if (message.id !== undefined) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: error.message } });
    }
  });
});

process.stderr.write(`cwmeditor MCP server ready (${tools.length} tools)\n`);
