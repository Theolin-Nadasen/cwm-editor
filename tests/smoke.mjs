import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = path.join(root, "tests", "tmp");
const cli = path.join(root, "cwmeditor.mjs");

fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

const master = path.join(tmp, "master.mp4");
const broll = path.join(tmp, "broll.mp4");
const meme = path.join(tmp, "meme.png");

execFileSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=12",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  master,
]);

execFileSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=6",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an",
  broll,
]);

execFileSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "color=c=0xff2d95:s=300x300:d=1",
  "-frames:v", "1",
  meme,
]);

function cwmeditor(args) {
  const out = execFileSync("node", [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CWMEDITOR_QUIET: "1" },
  });
  return JSON.parse(out);
}

const project = path.join(tmp, "project");

const steps = [];
steps.push(cwmeditor(["init", project, "--source", master, "--name", "smoke"]));
steps.push(cwmeditor(["status", project]));
steps.push(cwmeditor(["cut", project, "--from", "3", "--to", "4", "--label", "filler"]));
steps.push(cwmeditor(["broll", project, "--from", "5", "--to", "7", "--src", broll]));
steps.push(cwmeditor(["meme", project, "--at", "2", "--src", meme, "--dur", "1", "--scale", "0.35"]));
steps.push(cwmeditor(["text", project, "--at", "8", "--text", "hello cwmeditor"]));
steps.push(cwmeditor(["preview", project]));

const output = path.join(project, "out", "smoke-preview.mp4");
if (!fs.existsSync(output)) throw new Error("Preview render missing");

// Caption pass: a fake transcript proves karaoke + cut remapping without needing TTS.
const transcript = path.join(tmp, "transcript.json");
const words = [];
for (let i = 0; i < 22; i += 1) {
  words.push({
    word: ["we", "build", "things", "here", "and", "the", "cut", "removes", "this", "part"][i % 10],
    start: i * 0.5,
    end: i * 0.5 + 0.4,
    probability: 1,
  });
}
fs.writeFileSync(
  transcript,
  JSON.stringify({
    source: "master.mp4",
    duration: 12,
    language: "en",
    text: words.map((w) => w.word).join(" "),
    segments: [{ id: 0, start: 0, end: 11, text: "test", words }],
  }),
);
steps.push(cwmeditor(["use-transcript", project, "--file", transcript]));
steps.push(cwmeditor(["preview", project]));

const ass = fs.readFileSync(path.join(project, "work", "captions.ass"), "utf8");
if (!ass.includes("MarginV, Effect, Text")) throw new Error("ASS event format is malformed");
if (!ass.includes("\\k")) throw new Error("ASS has no karaoke timing");

const qc = cwmeditor(["qc", project, "--file", output]);
const review = cwmeditor(["review", project, "--file", output]);

console.log(JSON.stringify({ steps, qc, review }, null, 2));

if (Math.abs(qc.duration - 11) > 0.6) {
  throw new Error(`Duration drift: expected ~11s, got ${qc.duration}s`);
}
if (qc.blackFrames.length) {
  throw new Error(`Black frames detected: ${JSON.stringify(qc.blackFrames)}`);
}
if (!fs.existsSync(path.join(project, "out", "review.html"))) {
  throw new Error("Review sheet missing");
}

// Fast path: no b-roll, no memes, should collapse to a single ffmpeg pass.
const fastProject = path.join(tmp, "fast");
cwmeditor(["init", fastProject, "--source", master, "--name", "fast"]);
cwmeditor(["use-transcript", fastProject, "--file", transcript]);
cwmeditor(["theme", fastProject, "--name", "clean"]);
const fast = cwmeditor(["preview", fastProject]);
if (!fast.fast) throw new Error("Expected the single-pass fast path");
if (!fs.existsSync(fast.output)) throw new Error("Fast path output missing");

if (qc.sampleRate !== 48000 || !qc.sampleRateOk) {
  throw new Error(`Expected 48 kHz output, got ${qc.sampleRate}`);
}

// QC path handling: project-relative and cwd-relative paths must both resolve.
const qcRelative = cwmeditor(["qc", fastProject, "--file", "out/fast-preview.mp4"]);
if (!qcRelative.file.endsWith(path.join("fast", "out", "fast-preview.mp4"))) {
  throw new Error(`Project-relative qc path resolved badly: ${qcRelative.file}`);
}
const qcCwd = cwmeditor(["qc", fastProject, "--file", path.relative(root, fast.output)]);
if (!qcCwd.durationOk) throw new Error("cwd-relative qc path failed");

// Plan sound defaults: every overlay op defaults to no sound and honors explicit sound + --silent.
const planProject = path.join(tmp, "plan");
cwmeditor(["init", planProject, "--source", master, "--name", "plan"]);
const planFile = path.join(tmp, "plan.json");
fs.writeFileSync(
  planFile,
  JSON.stringify({
    version: 1,
    timebase: "master",
    profile: "tutorial",
    theme: "clean",
    sections: [
      {
        id: "part-1",
        title: "Part 1",
        start: 0,
        end: 12,
        ops: [
          { op: "chapter", at: 2, part: "PART 1", title: "Start" },
          { op: "stat", at: 5, value: 42, label: "errors", sound: "ding" },
          { op: "sticker", at: 8, name: "fire" },
        ],
      },
    ],
    audio: { loudness: "youtube", sfx: [] },
  }),
);
cwmeditor(["plan-set", planProject, "--file", planFile]);
cwmeditor(["plan-apply", planProject]);
const planState = JSON.parse(fs.readFileSync(path.join(planProject, "project.json"), "utf8"));
const byKind = Object.fromEntries(planState.overlays.map((overlay) => [overlay.kind, overlay.sound]));
if (byKind.chapter !== "none") throw new Error(`Plan chapter sound should default to none, got ${byKind.chapter}`);
if (byKind.sticker !== "none") throw new Error(`Plan sticker sound should default to none, got ${byKind.sticker}`);
if (byKind.stat !== "ding") throw new Error(`Plan explicit sound lost: ${byKind.stat}`);
if (planState.theme !== "clean") throw new Error("Plan theme was not applied");
cwmeditor(["plan-apply", planProject, "--silent"]);
const silentState = JSON.parse(fs.readFileSync(path.join(planProject, "project.json"), "utf8"));
if (silentState.overlays.some((overlay) => overlay.sound && overlay.sound !== "none")) {
  throw new Error("plan-apply --silent left overlay sounds on");
}
const offSounds = cwmeditor(["overlay-sounds", planProject, "--off"]);
if (offSounds.overlaySounds !== false) throw new Error("overlay-sounds --off did not persist");

// Cold open + transcript fixes + range preview + frame + chapters/SEO.
const hookProject = path.join(tmp, "hook");
cwmeditor(["init", hookProject, "--source", master, "--name", "hook"]);
const hookTranscript = path.join(hookProject, "transcript.json");
const hookWords = [];
const tokens = ["hello", "world", "vivix", "A1", ".2", "is", "here", "studio", ".vivix", ".ai", "thio", "tests", "hook", "words", "after", "cut", "again", "more", "stuff", "end"];
for (let i = 0; i < 24; i += 1) {
  hookWords.push({ word: tokens[i % tokens.length], start: i * 0.5, end: i * 0.5 + 0.4, probability: 1 });
}
fs.writeFileSync(
  hookTranscript,
  JSON.stringify({
    source: "master.mp4",
    duration: 12,
    language: "en",
    text: hookWords.map((w) => w.word).join(" "),
    segments: [{ id: 0, start: 0, end: 11.9, text: hookWords.map((w) => w.word).join(" "), words: hookWords }],
  }),
);
cwmeditor(["use-transcript", hookProject, "--file", hookTranscript]);
const fixed = cwmeditor(["transcript-fix", hookProject, "--fix", "thio=Theo"]);
if (fixed.replacements < 1 || fixed.merged < 1) throw new Error(`transcript-fix did not replace/merge: ${JSON.stringify(fixed)}`);
const fixedTranscript = JSON.parse(fs.readFileSync(hookTranscript, "utf8"));
const joined = fixedTranscript.segments[0].words.map((w) => w.word);
if (!joined.includes("Theo")) throw new Error("transcript-fix did not replace thio -> Theo");
if (!joined.includes("A1.2")) throw new Error("transcript-fix did not merge A1 + .2 -> A1.2");
if (!joined.includes("studio.vivix.ai")) throw new Error("transcript-fix did not merge studio.vivix.ai");
if (!fs.existsSync(path.join(hookProject, "transcript.full.json"))) throw new Error("transcript.full.json backup missing");
const hookCut = cwmeditor(["cut", hookProject, "--from", "2", "--to", "3"]);
if (hookCut.removed !== 1) throw new Error("Hook project cut failed");
const hookAdd = cwmeditor(["hook", hookProject, "--from", "6", "--to", "8", "--label", "Cold open"]);
if (hookAdd.hookDuration !== 2) throw new Error(`Wrong hook duration: ${hookAdd.hookDuration}`);
const hookText = cwmeditor(["text", hookProject, "--at", "9", "--text", "after the hook"]);
if (Math.abs(hookText.at - 9) > 0.01) throw new Error(`Output-timeline overlay time lost hook offset: ${hookText.at}`);
const hookPreview = cwmeditor(["preview", hookProject]);
if (Math.abs(hookPreview.duration - 13) > 0.5) throw new Error(`Hooked preview duration wrong: ${hookPreview.duration}`);
const hookQc = cwmeditor(["qc", hookProject]);
if (!hookQc.durationOk || hookQc.expected !== 13 || hookQc.extras.hook !== 2) {
  throw new Error(`Hook QC mismatch: ${JSON.stringify(hookQc)}`);
}
if (!hookQc.sampleRateOk) throw new Error("Hook output is not 48 kHz");
const hookAss = fs.readFileSync(path.join(hookProject, "work", "hook-e1.ass"), "utf8");
if (!hookAss.includes("\\k")) throw new Error("Hook captions missing karaoke timing");
const range = cwmeditor(["preview", hookProject, "--from", "4", "--to", "7"]);
if (Math.abs(range.duration - 3) > 0.4 || Math.abs(range.range.duration - 3) > 0.1) {
  throw new Error(`Range preview duration wrong: ${JSON.stringify(range)}`);
}
const freshFrame = cwmeditor(["frame", hookProject, "--at", "5", "--fresh", "--out", path.join(tmp, "frame.png")]);
if (!fs.existsSync(freshFrame.file) || !freshFrame.rendered) throw new Error("Fresh frame render missing");
const chapters = cwmeditor(["chapters", hookProject]);
if (!chapters.text.startsWith("0:00 Cold open")) throw new Error(`Chapters missing hook: ${chapters.text}`);
const seoResult = cwmeditor(["seo", hookProject]);
if (!fs.existsSync(seoResult.file) || !seoResult.text.includes("0:00 Cold open")) {
  throw new Error("SEO export missing chapters/hook");
}
const hookReview = cwmeditor(["review", hookProject]);
const reviewHtml = fs.readFileSync(hookReview.file, "utf8");
if (!reviewHtml.includes("Extras (hook / outro)")) throw new Error("Review does not list extras");
if (!reviewHtml.includes("hook 2s")) throw new Error("Review does not show hook offset");
const srt = cwmeditor(["captions-export", hookProject, "--format", "srt"]);
if (!fs.existsSync(srt.file) || !fs.readFileSync(srt.file, "utf8").includes("-->")) {
  throw new Error("SRT export failed");
}
const ignore = cwmeditor(["captions-ignore", hookProject, "--from", "5", "--to", "7"]);
if (ignore.captionSkips !== 1) throw new Error("captions-ignore failed");
const srtAfter = cwmeditor(["captions-export", hookProject, "--format", "srt"]);
if (srtAfter.cues >= srt.cues) throw new Error("captions-ignore did not suppress cues");

// Cut snapping to frame and word boundaries.
const snapFrame = cwmeditor(["cut-preview", hookProject, "--from", "4.13", "--to", "6.77", "--snap", "frame"]);
if (Math.abs(snapFrame.snap.from - 4.1333) > 0.002) throw new Error("Frame snap did not snap");
const snapWord = cwmeditor(["cut-preview", hookProject, "--from", "4.13", "--to", "6.77", "--snap", "word"]);
if (snapWord.snap.snap !== "word" || snapWord.snap.points < 2) throw new Error("Word snap failed");

// OBS trim + gap scan on a synthetic start/stop recording.
const obsMaster = path.join(tmp, "obs.mp4");
execFileSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "color=c=blue:s=640x360:r=30:d=1",
  "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=5",
  "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30:d=2",
  "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1.2",
  "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4.8",
  "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=2",
  "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]",
  "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  obsMaster,
]);
const obsProject = path.join(tmp, "obs");
cwmeditor(["init", obsProject, "--source", obsMaster, "--name", "obs"]);
const obs = cwmeditor(["obs-trim", obsProject]);
if (obs.suggestions.length !== 2) throw new Error(`Expected 2 OBS trim suggestions, got ${obs.suggestions.length}`);
const gaps = cwmeditor(["gaps", obsProject, "--min-gap", "1", "--sheet"]);
if (gaps.count < 2) throw new Error(`Expected gaps, got ${gaps.count}`);
if (!fs.existsSync(gaps.sheet)) throw new Error("Gap contact sheet missing");

// Vertical: a 16:9 source should pad with blur, not crop, and portrait cards should render.
const vertical = path.join(tmp, "vertical");
const vinit = cwmeditor(["init", vertical, "--source", master, "--preset", "tiktok", "--name", "vertical"]);
if (vinit.format !== "1080x1920 @ 30fps") throw new Error(`Bad vertical format: ${vinit.format}`);
if (vinit.fit !== "blur") throw new Error(`Bad vertical fit: ${vinit.fit}`);
cwmeditor(["text", vertical, "--at", "0.5", "--text", "POV: vertical", "--pos", "bottom"]);
cwmeditor(["chat", vertical, "--at", "2", "--msgs", "one|two|three", "--dur", "2"]);
const vfmt = cwmeditor(["format", vertical, "--fit", "pad"]);
if (vfmt.fit !== "pad") throw new Error(`format did not update fit: ${vfmt.fit}`);
const vprev = cwmeditor(["preview", vertical]);
if (vprev.size !== "540x960") throw new Error(`Bad vertical preview size: ${vprev.size}`);
if (!fs.existsSync(vprev.output)) throw new Error("Vertical preview missing");

console.log("\nSMOKE OK");
