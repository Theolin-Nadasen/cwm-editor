import fs from "node:fs";
import path from "node:path";
import {
  extraDuration,
  extrasBefore,
  extrasOf,
  masterToEdited,
  projectPaths,
  totalDuration,
} from "./project.mjs";
import { round } from "./util.mjs";

export function youtubeTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

export function collectChapters(project, { hookLabel = null } = {}) {
  const chapters = [];
  const before = extrasBefore(project);
  let cursor = 0;
  for (const extra of extrasOf(project, "hook")) {
    const label = hookLabel ?? (extra.label && extra.label !== "hook" ? extra.label : "Cold open");
    chapters.push({ at: round(cursor, 2), label });
    cursor += extraDuration(extra);
  }

  const overlays = (project.overlays ?? [])
    .filter((overlay) => overlay.kind === "chapter")
    .map((overlay) => {
      const at = before + masterToEdited(project, overlay.at);
      const spec = overlay.spec ?? {};
      const title = String(spec.title ?? "").trim();
      const part = String(spec.part ?? "").trim();
      const label = title || part || "Chapter";
      return { at: round(at, 2), label, part };
    })
    .sort((a, b) => a.at - b.at);

  for (const entry of overlays) {
    if (chapters.some((existing) => Math.abs(existing.at - entry.at) < 0.4 && existing.label === entry.label)) continue;
    chapters.push({ at: entry.at, label: entry.label });
  }
  chapters.sort((a, b) => a.at - b.at);

  if (!chapters.length || chapters[0].at > 0.5) {
    chapters.unshift({ at: 0, label: before > 0 ? "Cold open" : "Intro" });
  }
  if (chapters.length) {
    chapters[0].at = 0;
    chapters[0].label = chapters[0].label || "Intro";
  }
  // YouTube needs at least 3 chapters and 10s each; still return what exists
  // and report the warning from chaptersPackage/SEO.
  return chapters;
}

export function chaptersPackage(dir, project, { write = false } = {}) {
  const chapters = collectChapters(project);
  const lines = chapters.map((chapter) => `${youtubeTime(chapter.at)} ${chapter.label}`);
  const warnings = [];
  if (chapters.length < 3) warnings.push("YouTube chapters need at least 3 entries");
  for (let i = 1; i < chapters.length; i += 1) {
    if (chapters[i].at - chapters[i - 1].at < 10) {
      warnings.push(`"${chapters[i].label}" is less than 10s after "${chapters[i - 1].label}"`);
    }
  }
  let file = null;
  if (write) {
    const { out } = projectPaths(dir);
    fs.mkdirSync(out, { recursive: true });
    file = path.join(out, "chapters.txt");
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
  }
  return { chapters, text: lines.join("\n"), warnings, file };
}

function asList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value)
    .split(/[|\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function asTags(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((tag) => String(tag).trim()).filter(Boolean);
  return String(value)
    .split(/[,|]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function complianceChecks(titles) {
  const money = /\$\s?\d|usd|\bdollars?\b|\bprice\b/i;
  const hype = /\b(guaranteed?|win|profit|triple|free money|make money|get rich)\b/i;
  const checks = titles.map((title) => ({
    title,
    length: title.length,
    under70: title.length <= 70,
    moneyMentions: money.test(title),
    hypeWords: hype.test(title),
  }));
  return {
    checks,
    ok: checks.every((check) => check.under70 && !check.moneyMentions && !check.hypeWords),
  };
}

export function buildSeo(dir, project, { write = true, date = new Date() } = {}) {
  const seo = project.seo ?? {};
  const name = seo.videoTitle ?? project.name;
  const usedTitle = seo.usedTitle ?? seo.title ?? name;
  const titleOptions = Array.isArray(seo.titleOptions) ? seo.titleOptions : asList(seo.titleOptions);
  const titleLines = [];
  titleLines.push(`USED: ${usedTitle}`);
  for (const option of titleOptions) {
    if (typeof option === "string") titleLines.push(`- ${option}`);
    else if (option && typeof option === "object") {
      const tag = [option.label, option.note].filter(Boolean).join(" - ");
      titleLines.push(`- ${option.text}${tag ? ` (${tag})` : ""}`);
      if (option.why) titleLines.push(`  Why: ${option.why}`);
    }
  }
  const titles = [usedTitle, ...titleOptions.map((option) => (typeof option === "string" ? option : option?.text)).filter(Boolean)];
  const checks = complianceChecks(titles);

  const chapters = chaptersPackage(dir, project, { write: false });
  let description = String(seo.description ?? "").trim();
  if (!description) {
    description = `${name} - edited with CwmEditor.`;
  }
  const chapterBlock = `Chapters:\n${chapters.text}`;
  if (chapters.chapters.length > 1 || !/Chapters:/i.test(description)) {
    if (/Chapters:\s*\n[\s\S]*?(?=\n\s*\n|$)/i.test(description)) {
      description = description.replace(/Chapters:\s*\n[\s\S]*?(?=\n\s*\n|$)/i, chapterBlock);
    } else {
      description = `${description}\n\n${chapterBlock}`;
    }
  }

  const links = asList(seo.links);
  if (links.length && !/Links:/i.test(description)) {
    description += `\n\nLinks:\n${links.map((link) => (typeof link === "string" ? link : `${link.label}: ${link.url}`)).join("\n")}`;
  }
  const hashtags = asTags(seo.hashtags);
  if (hashtags.length && !hashtags.every((tag) => description.includes(tag))) {
    description += `\n\n${hashtags.map((tag) => (String(tag).startsWith("#") ? tag : `#${tag}`)).join(" ")}`;
  }
  if (seo.outroLine && !description.includes(seo.outroLine)) {
    description += `\n\n${seo.outroLine}`;
  }

  const tags = asTags(seo.tags);
  const runtime = seo.runtime ?? round(totalDuration(project), 1);
  const runtimeLabel = `${youtubeTime(runtime)}.${Math.round((runtime % 1) * 10)}`;
  const lines = [
    "CWM-THEO - VIDEO SEO",
    "================================================",
    `Series:    ${seo.series ?? ""}`,
    `Video:     ${name}`,
    `Project:   ${path.resolve(dir)}`,
    `Runtime:   ${runtimeLabel} (${runtime}s) - ${project.format.w}x${project.format.h}`,
    `Date:      ${date.toISOString().slice(0, 10)}`,
    "",
    "================================================",
    "TITLE OPTIONS",
    "================================================",
    ...titleLines,
    ...(seo.titleWhy?.length ? ["", "Why:", ...asList(seo.titleWhy).map((line) => `- ${line}`)] : []),
    "",
    "Safety check:",
    ...checks.checks.map(
      (check) =>
        `- ${check.length} chars, ${check.under70 ? "fits" : "OVER 70"}, ${
          check.moneyMentions ? "MONEY TERM FOUND" : "no money amounts"
        }, ${check.hypeWords ? "HYPE WORD FOUND" : "no hype words"}: ${check.title}`,
    ),
    "",
    "================================================",
    "DESCRIPTION (copy below the line as-is)",
    "================================================",
    "-------------------------- COPY FROM HERE --------------------------",
    description,
    "-------------------------- END COPY --------------------------",
    "",
    "================================================",
    "PINNED COMMENT",
    "================================================",
    String(seo.pinnedComment ?? "").trim(),
    "",
    "================================================",
    "TAGS (copy as one comma-separated line)",
    "================================================",
    tags.join(", "),
    "",
    "================================================",
    "CHAPTERS",
    "================================================",
    chapters.text,
    ...(chapters.warnings.length ? ["", "Warnings:", ...chapters.warnings.map((w) => `- ${w}`)] : []),
    "",
  ];
  const text = lines.join("\n");
  let file = null;
  if (write) {
    const { out } = projectPaths(dir);
    fs.mkdirSync(out, { recursive: true });
    file = path.join(out, `${project.name}-seo.txt`);
    fs.writeFileSync(file, `${text}\n`);
  }
  return {
    file,
    runtime: round(runtime, 2),
    title: usedTitle,
    titles,
    chapters: chapters.chapters,
    chaptersText: chapters.text,
    tags,
    checks,
    text,
  };
}
