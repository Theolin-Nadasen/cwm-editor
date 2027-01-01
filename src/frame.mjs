import fs from "node:fs";
import path from "node:path";
import {
  editedDuration,
  extrasBefore,
  outputToMain,
  projectPaths,
  resolveProjectFile,
  totalDuration,
} from "./project.mjs";
import { renderProject } from "./render.mjs";
import { latestOutput } from "./review.mjs";
import { ffmpeg, fmtTime, fwd, parseTime, probe, round } from "./util.mjs";

function pickExistingRender(dir, project, full) {
  const { out } = projectPaths(dir);
  const candidates = [];
  if (full) {
    candidates.push(path.join(out, `${project.name}.mp4`), path.join(out, `${project.name}-outro.mp4`));
  } else {
    candidates.push(path.join(out, `${project.name}-preview.mp4`), path.join(out, `${project.name}.mp4`));
  }
  const existing = candidates.filter((file) => fs.existsSync(file));
  if (existing.length) {
    return existing
      .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0].file;
  }
  if (full) return null;
  const latest = latestOutput(dir);
  if (!latest) return null;
  const base = path.basename(latest);
  if (/-range|frame-tmp/.test(base)) return null;
  return latest;
}

async function extractFrame(video, at, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await ffmpeg([
    "-ss", String(round(Math.max(0, at), 3)),
    "-i", fwd(video),
    "-frames:v", "1",
    "-q:v", "2",
    "-update", "1",
    fwd(outFile),
  ]);
  return outFile;
}

// One frame with cuts, overlays, captions and extras applied. Uses an
// existing render when it exists, otherwise renders just a tiny window around
// the requested moment (much faster than a full preview).
export async function buildFrame(dir, project, { at, full = false, file = null, fresh = false, out = null } = {}) {
  if (at === undefined || at === null) throw new Error("frame needs --at <time>");
  const outputAt = parseTime(at);
  const paths = projectPaths(dir);
  fs.mkdirSync(path.join(paths.out, "frames"), { recursive: true });
  const projectFile = path.join(paths.root, "project.json");
  const projectMtime = fs.existsSync(projectFile) ? fs.statSync(projectFile).mtimeMs : 0;

  let source = null;
  let useAt = outputAt;
  let rendered = false;
  let stale = false;

  if (file) {
    source = resolveProjectFile(dir, file);
    if (!fs.existsSync(source)) throw new Error(`Render not found: ${file}`);
    stale = fs.statSync(source).mtimeMs < projectMtime;
  } else if (!fresh) {
    const candidate = pickExistingRender(dir, project, full);
    if (candidate) {
      source = candidate;
      stale = fs.statSync(source).mtimeMs < projectMtime;
    }
  }

  if (!source) {
    const before = extrasBefore(project);
    if (outputAt < before - 0.001) {
      // The requested moment is in the hook; a full render is the only path
      // that includes the hook on its own.
      const result = await renderProject(dir, { preview: !full });
      source = result.output;
      useAt = outputAt;
      rendered = true;
    } else {
      const mainDur = editedDuration(project);
      const local = Math.max(0, Math.min(mainDur, outputToMain(project, outputAt)));
      const from = Math.max(0, local - 0.12);
      const to = Math.min(mainDur, local + 0.25);
      const result = await renderProject(dir, {
        preview: !full,
        from: round(from, 3),
        to: round(to, 3),
        outName: `${project.name}-frame-tmp`,
      });
      source = result.output;
      useAt = Math.max(0, local - from);
      rendered = true;
    }
  }

  if (!rendered && source && source !== file) {
    const sourceInfo = await probe(source).catch(() => null);
    if (sourceInfo && Math.abs(sourceInfo.duration - totalDuration(project)) > 0.8 && !file) {
      stale = true;
    }
  }

  const label = fmtTime(outputAt).replace(/:/g, "-");
  const outFile = out
    ? path.resolve(out)
    : path.join(paths.out, "frames", `frame-${label}${full ? "-full" : ""}.png`);
  await extractFrame(source, useAt, outFile);
  const info = await probe(outFile).catch(() => ({ width: null, height: null }));
  return {
    file: outFile,
    at: round(outputAt, 2),
    source,
    rendered,
    stale,
    size: `${info.width}x${info.height}`,
  };
}
