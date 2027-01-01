import fs from "node:fs";
import path from "node:path";
import {
  editedDuration,
  extrasBefore,
  isCutAway,
  keptRanges,
  mainToOutput,
  masterToEdited,
  projectPaths,
  resolveMember,
} from "./project.mjs";
import * as ops from "./ops.mjs";
import { ffmpeg, fwd, parseTime, probe, round, run } from "./util.mjs";

function parseSilences(stderr) {
  const hits = [];
  const starts = [...stderr.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  for (let i = 0; i < starts.length; i += 1) {
    hits.push({
      start: Math.max(0, starts[i]),
      end: ends[i] ?? Number.POSITIVE_INFINITY,
    });
  }
  return hits;
}

function parseFreeze(stderr) {
  const hits = [];
  const starts = [...stderr.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/freeze_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  for (let i = 0; i < starts.length; i += 1) {
    hits.push({ start: starts[i], end: ends[i] ?? Number.POSITIVE_INFINITY });
  }
  return hits;
}

function parseSceneTimes(stderr) {
  const times = [];
  for (const match of stderr.matchAll(/pts_time:([\d.]+)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && !times.some((t) => Math.abs(t - value) < 0.01)) times.push(value);
  }
  return times;
}

function transcriptOf(dir, project) {
  if (project._transcript) return project._transcript;
  if (!project.transcript) return null;
  const file = resolveMember(dir, project.transcript);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function wordsOf(transcript) {
  return (transcript?.segments ?? []).flatMap((segment) => segment.words ?? []);
}

// Master-time audio silence intervals.
export async function detectSilences(dir, project, { noise = "-45dB", minDur = 0.4 } = {}) {
  const master = resolveMember(dir, project.master.audio ?? project.master.video);
  const info = await probe(master);
  if (!info.hasAudio) return [];
  try {
    const { stderr } = await run("ffmpeg", [
      "-hide_banner", "-loglevel", "info", "-y",
      "-i", fwd(master),
      "-af", `silencedetect=noise=${noise}:d=${minDur}`,
      "-vn", "-f", "null", "-",
    ]);
    const total = project.master.duration || info.duration;
    return parseSilences(stderr)
      .map((hit) => ({ start: hit.start, end: Math.min(total, Number.isFinite(hit.end) ? hit.end : total) }))
      .filter((hit) => hit.end - hit.start > 0.05);
  } catch {
    return [];
  }
}

// Master ranges (in output-timeline time) where the kept edit is silent.
function keptIntervals(project, masterIntervals) {
  const ranges = keptRanges(project);
  const before = extrasBefore(project);
  const out = [];
  for (const interval of masterIntervals) {
    for (const range of ranges) {
      const start = Math.max(interval.start, range.start);
      const end = Math.min(interval.end, range.end);
      if (end - start < 0.05) continue;
      const editedStart = masterToEdited(project, start);
      const editedEnd = masterToEdited(project, end);
      if (editedEnd - editedStart < 0.05) continue;
      out.push({
        start: before + editedStart,
        end: before + editedEnd,
        masterStart: start,
        masterEnd: end,
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function wordBoundaries(project) {
  const before = extrasBefore(project);
  const points = [];
  for (const word of wordsOf(project._transcript)) {
    const mid = (word.start + word.end) / 2;
    if (isCutAway(project, mid)) continue;
    const start = before + masterToEdited(project, word.start);
    const end = before + masterToEdited(project, word.end);
    if (end - start <= 0.01) continue;
    points.push(round(start, 3), round(end, 3));
  }
  return [...new Set(points)].sort((a, b) => a - b);
}

export async function silenceBoundaries(dir, project, options = {}) {
  const silences = await detectSilences(dir, project, { minDur: 0.25, ...options });
  const points = [];
  for (const interval of keptIntervals(project, silences)) {
    points.push(round(interval.start, 3), round(interval.end, 3));
  }
  return [...new Set(points)].sort((a, b) => a - b);
}

function nearest(points, value) {
  if (!points.length) return value;
  let best = points[0];
  let distance = Math.abs(points[0] - value);
  for (const point of points) {
    const d = Math.abs(point - value);
    if (d <= distance) {
      best = point;
      distance = d;
    }
  }
  return best;
}

// Snaps a cut range in output-timeline time to frame, word or silence boundaries.
export async function snapRange(dir, project, { from, to, snap = null }) {
  let start = parseTime(from);
  let end = parseTime(to);
  if (!snap || snap === "none") return { from: start, to: end, snap: null, points: null };
  const mode = String(snap).toLowerCase();
  if (mode === "frame") {
    const fps = Number(project.format.fps ?? 30);
    start = Math.round(start * fps) / fps;
    end = Math.round(end * fps) / fps;
    return { from: round(start, 4), to: round(end, 4), snap: "frame", fps };
  }
  if (mode === "word") {
    const points = wordBoundaries(project);
    if (!points.length) {
      return { from: start, to: end, snap: "word", warning: "No transcript words to snap to; left unchanged." };
    }
    const snapped = { from: nearest(points, start), to: nearest(points, end) };
    return { from: round(snapped.from, 3), to: round(snapped.to, 3), snap: "word", points: points.length };
  }
  if (mode === "silence") {
    const points = await silenceBoundaries(dir, project);
    if (!points.length) {
      return { from: start, to: end, snap: "silence", warning: "No silence boundaries found; left unchanged." };
    }
    return {
      from: round(nearest(points, start), 3),
      to: round(nearest(points, end), 3),
      snap: "silence",
      points: points.length,
    };
  }
  throw new Error(`Unknown snap mode "${snap}". Use frame, word or silence.`);
}

async function sceneTimesInWindow(master, start, length, threshold = 0.25) {
  try {
    const { stderr } = await run("ffmpeg", [
      "-hide_banner", "-loglevel", "info", "-y",
      "-ss", String(round(start, 3)),
      "-t", String(round(length, 3)),
      "-i", fwd(master),
      "-vf", `select='gt(scene,${threshold})',showinfo`,
      "-an", "-f", "null", "-",
    ]);
    return parseSceneTimes(stderr).map((t) => start + t);
  } catch {
    return [];
  }
}

// Proposes OBS start/stop-screen cuts from scene changes, speech edges and silence.
export async function obsTrim(dir, project, { edge = 8, sceneThreshold = 0.25, apply = false, minCut = 0.15 } = {}) {
  const master = resolveMember(dir, project.master.video);
  const total = project.master.duration;
  const window = Math.min(Number(edge) || 8, total / 2);
  const transcript = transcriptOf(dir, project);
  const words = wordsOf(transcript);
  const silences = await detectSilences(dir, project, { minDur: 0.35 });
  const leadScenes = await sceneTimesInWindow(master, 0, window, sceneThreshold);
  const tailStart = Math.max(0, total - window);
  const tailScenes = await sceneTimesInWindow(master, tailStart, window, sceneThreshold);
  const firstWord = words.length ? words[0] : null;
  const lastWord = words.length ? words[words.length - 1] : null;

  const before = extrasBefore(project);
  const toOutput = (masterTime) => round(before + masterToEdited(project, masterTime), 3);

  const suggestions = [];
  const evidence = [];

  // Leading cut: scene change marking real content, or speech start.
  const leadCandidates = [];
  if (leadScenes.length) leadCandidates.push({ at: leadScenes[0], why: `scene change at ${round(leadScenes[0], 2)}s` });
  if (firstWord && firstWord.start > 0) {
    leadCandidates.push({ at: Math.max(0, firstWord.start - 0.2), why: `first word starts at ${round(firstWord.start, 2)}s` });
  }
  const leadSilence = silences.find((s) => s.start <= 0.05 && s.end < total - 0.2);
  if (leadSilence) leadCandidates.push({ at: leadSilence.end, why: `audio starts after silence at ${round(leadSilence.end, 2)}s` });

  if (leadCandidates.length) {
    // Prefer the earliest credible boundary so OBS chrome is fully removed.
    const chosen = leadCandidates.sort((a, b) => a.at - b.at)[0];
    if (chosen.at >= minCut && chosen.at <= window) {
      suggestions.push({
        kind: "cut",
        from: 0,
        to: toOutput(chosen.at),
        masterFrom: 0,
        masterTo: round(chosen.at, 3),
        label: "OBS start screen",
        reason: chosen.why,
        confidence: leadScenes.length ? "high" : "medium",
      });
    }
  }

  // Trailing cut: scene change to the OBS stop screen or speech end.
  const tailCandidates = [];
  const lastScene = tailScenes.length ? tailScenes[tailScenes.length - 1] : null;
  if (lastScene != null && lastScene > total - window) {
    tailCandidates.push({ at: lastScene, why: `scene change at ${round(lastScene, 2)}s` });
  }
  if (lastWord && lastWord.end < total - 0.2) {
    tailCandidates.push({ at: Math.min(total, lastWord.end + 0.3), why: `last word ends at ${round(lastWord.end, 2)}s` });
  }
  const tailSilence = [...silences].reverse().find((s) => s.end >= total - 0.2 && s.start > 0.2);
  if (tailSilence) tailCandidates.push({ at: tailSilence.start, why: `audio stops at ${round(tailSilence.start, 2)}s` });

  if (tailCandidates.length) {
    // Prefer the latest credible boundary so the stop screen is gone but the
    // final line is kept.
    let eligible = tailCandidates;
    if (lastWord) eligible = eligible.filter((entry) => entry.at >= lastWord.end - 0.05);
    if (!eligible.length) eligible = tailCandidates;
    const chosen = eligible.sort((a, b) => b.at - a.at)[0];
    if (chosen.at <= total - minCut && chosen.at >= tailStart) {
      suggestions.push({
        kind: "cut",
        from: toOutput(chosen.at),
        to: round(totalDurationSafe(project), 3),
        masterFrom: round(chosen.at, 3),
        masterTo: round(total, 3),
        label: "OBS stop screen",
        reason: chosen.why,
        confidence: lastScene != null ? "high" : "medium",
      });
    }
  }

  evidence.push({
    window: round(window, 2),
    leadScenes: leadScenes.map((t) => round(t, 2)),
    tailScenes: tailScenes.map((t) => round(t, 2)),
    firstWordStart: firstWord ? round(firstWord.start, 2) : null,
    lastWordEnd: lastWord ? round(lastWord.end, 2) : null,
    silenceCount: silences.length,
  });

  let applied = [];
  if (apply && suggestions.length) {
    // Apply from the end backwards so earlier output-timeline times stay valid.
    for (const suggestion of [...suggestions].sort((a, b) => b.from - a.from)) {
      const result = ops.addCut(project, {
        from: suggestion.from,
        to: suggestion.to,
        label: suggestion.label,
      });
      applied.push({ ...suggestion, id: result.id, removed: result.removed });
    }
  }

  return { suggestions, applied, evidence };
}

function totalDurationSafe(project) {
  const after = (project.extras ?? [])
    .filter((e) => (e.kind ?? "hook") === "outro")
    .reduce((sum, e) => sum + Number(e.duration ?? (e.to - e.from) ?? 0), 0);
  return extrasBefore(project) + editedDuration(project) + after;
}

// Lists silences / transcript gaps (and optionally frozen screens) with word context.
export async function findGaps(dir, project, { minGap = 1.2, noise = "-45dB", freeze = false } = {}) {
  const total = project.master.duration;
  const transcript = transcriptOf(dir, project);
  const words = wordsOf(transcript);
  const silences = await detectSilences(dir, project, { noise, minDur: minGap });
  const before = extrasBefore(project);
  const raw = [];

  for (const interval of keptIntervals(project, silences)) {
    if (interval.end - interval.start >= minGap - 0.05) {
      raw.push({ start: interval.start, end: interval.end, source: "silence" });
    }
  }

  // Transcript pauses that survive cuts.
  const kept = keptRanges(project);
  for (let i = 1; i < words.length; i += 1) {
    const gapStart = words[i - 1].end;
    const gapEnd = words[i].start;
    if (gapEnd - gapStart < minGap) continue;
    for (const range of kept) {
      const start = Math.max(gapStart, range.start);
      const end = Math.min(gapEnd, range.end);
      if (end - start < minGap - 0.05) continue;
      const editedStart = masterToEdited(project, start);
      const editedEnd = masterToEdited(project, end);
      raw.push({
        start: before + editedStart,
        end: before + editedEnd,
        source: "transcript",
        masterStart: start,
        masterEnd: end,
      });
    }
  }

  if (freeze) {
    const master = resolveMember(dir, project.master.video);
    try {
      const { stderr } = await run("ffmpeg", [
        "-hide_banner", "-loglevel", "info", "-y",
        "-i", fwd(master),
        "-vf", `freezedetect=n=-60dB:d=${Number(minGap)}`,
        "-an", "-f", "null", "-",
      ]);
      for (const hit of parseFreeze(stderr)) {
        const end = Math.min(total, Number.isFinite(hit.end) ? hit.end : total);
        for (const range of kept) {
          const start = Math.max(hit.start, range.start);
          const stop = Math.min(end, range.end);
          if (stop - start < minGap - 0.05) continue;
          raw.push({
            start: before + masterToEdited(project, start),
            end: before + masterToEdited(project, stop),
            source: "freeze",
          });
        }
      }
    } catch {
      // Freeze detection is optional.
    }
  }

  raw.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const gap of raw) {
    const last = merged[merged.length - 1];
    if (last && gap.start <= last.end + 0.15) {
      last.end = Math.max(last.end, gap.end);
      if (!last.sources.includes(gap.source)) last.sources.push(gap.source);
    } else {
      merged.push({ start: gap.start, end: gap.end, sources: [gap.source] });
    }
  }

  const editedWords = [];
  for (const word of words) {
    const mid = (word.start + word.end) / 2;
    if (isCutAway(project, mid)) continue;
    editedWords.push({
      text: String(word.word ?? "").trim(),
      start: before + masterToEdited(project, word.start),
      end: before + masterToEdited(project, word.end),
    });
  }

  const gaps = merged
    .map((gap) => {
      const prior = editedWords.filter((w) => w.end <= gap.start + 0.05).at(-1);
      const next = editedWords.find((w) => w.start >= gap.end - 0.05);
      return {
        from: round(gap.start, 2),
        to: round(gap.end, 2),
        duration: round(gap.end - gap.start, 2),
        kind: gap.sources.includes("silence") ? "silence" : gap.sources.includes("freeze") ? "static" : "pause",
        sources: gap.sources,
        before: prior?.text ?? "",
        after: next?.text ?? "",
        context:
          !prior && !next
            ? "(no speech around gap)"
            : `${prior?.text ?? "..."} [ ... ] ${next?.text ?? "..."}`,
      };
    })
    .filter((gap) => gap.duration >= minGap - 0.05);

  return { minGap: Number(minGap), count: gaps.length, gaps };
}

export async function writeGapSheet(dir, project, gaps) {
  if (!gaps.length) return null;
  const paths = projectPaths(dir);
  const folder = path.join(paths.work, "gaps");
  fs.mkdirSync(folder, { recursive: true });
  const master = resolveMember(dir, project.master.video);
  const max = Math.min(gaps.length, 12);
  const before = extrasBefore(project);
  for (let i = 0; i < max; i += 1) {
    const gap = gaps[i];
    const mid = (gap.from + gap.to) / 2;
    let masterTime = mid;
    // Convert output mid back to master using approximate inverse mapping.
    if (mid >= before) {
      const local = mid - before;
      let removed = 0;
      for (const cut of [...project.cuts].sort((a, b) => a.start - b.start)) {
        if (local < cut.start - removed) break;
        removed += cut.end - cut.start;
      }
      masterTime = local + removed;
    }
    await ffmpeg([
      "-ss", String(round(masterTime, 3)),
      "-i", fwd(master),
      "-frames:v", "1",
      "-vf", "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:color=black",
      fwd(path.join(folder, `gap-${String(i + 1).padStart(2, "0")}.png`)),
    ]);
  }
  // Pad to a full 4x3 tile so ffmpeg always emits the sheet.
  for (let i = max; i < 12; i += 1) {
    fs.copyFileSync(
      path.join(folder, "gap-01.png"),
      path.join(folder, `gap-${String(i + 1).padStart(2, "0")}.png`),
    );
  }
  const sheet = path.join(paths.out, "gaps.jpg");
  fs.mkdirSync(paths.out, { recursive: true });
  await ffmpeg([
    "-framerate", "1",
    "-i", fwd(path.join(folder, "gap-%02d.png")),
    "-frames:v", "1",
    "-vf", "tile=4x3:padding=4:margin=4:color=0x0b0b12",
    "-q:v", "3",
    fwd(sheet),
  ]);
  return sheet;
}
