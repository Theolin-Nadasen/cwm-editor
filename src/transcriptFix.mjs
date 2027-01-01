import fs from "node:fs";
import path from "node:path";
import { resolveMember, resolveProjectFile } from "./project.mjs";

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normToken(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

function phraseRegex(from) {
  const parts = String(from).trim().split(/\s+/).filter(Boolean).map(escapeRegex);
  return new RegExp(parts.join("\\s+"), "gi");
}

function replaceInSegmentText(text, replacements) {
  let value = String(text ?? "");
  for (const { from, to } of replacements) {
    if (!from) continue;
    value = value.replace(phraseRegex(from), () => to);
  }
  // Contract tokens like "A1 .2" / "studio .vivix .ai" after fixes.
  value = value.replace(/\s+([._-][A-Za-z0-9])/g, "$1");
  return value;
}

// Applies literal phrase/word replacements to a transcript and merges tokens
// split around dots/dashes (A1 + .2 -> A1.2, studio + .vivix + .ai -> one token).
export function applyTranscriptFixes(transcript, { replacements = [], merge = true } = {}) {
  const summary = {
    replacements: 0,
    merged: 0,
    wordsBefore: 0,
    wordsAfter: 0,
    applied: [],
  };

  for (const segment of transcript.segments ?? []) {
    const originalWords = Array.isArray(segment.words) ? segment.words : [];
    summary.wordsBefore += originalWords.length;
    let words = originalWords.map((word) => ({ ...word }));

    for (const { from, to } of replacements) {
      const phrase = String(from ?? "").trim();
      if (!phrase) continue;
      const target = String(to ?? "");
      const phraseParts = phrase.toLowerCase().split(/\s+/).filter(Boolean);
      let hits = 0;

      if (phraseParts.length === 1) {
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(phrase)}(?![A-Za-z0-9])`, "gi");
        for (const word of words) {
          const raw = String(word.word ?? "");
          const next = raw.replace(re, () => target);
          if (next !== raw) {
            word.word = next;
            hits += 1;
          }
        }
      } else {
        for (let i = 0; i <= words.length - phraseParts.length; ) {
          let matched = true;
          for (let j = 0; j < phraseParts.length; j += 1) {
            if (normToken(words[i + j].word) !== phraseParts[j]) {
              matched = false;
              break;
            }
          }
          if (!matched) {
            i += 1;
            continue;
          }
          // Preserve punctuation around the phrase when it hugs the first/last token.
          const firstRaw = String(words[i].word ?? "");
          const trailing = firstRaw.match(/[^A-Za-z0-9]*$/)?.[0] ?? "";
          const mergedWord = {
            ...words[i],
            word: `${target}${trailing}`,
            start: words[i].start,
            end: words[i + phraseParts.length - 1].end,
            probability: Math.min(
              ...words.slice(i, i + phraseParts.length).map((w) => Number(w.probability ?? 1)),
            ),
          };
          words.splice(i, phraseParts.length, mergedWord);
          hits += 1;
        }
      }
      if (hits) {
        summary.replacements += hits;
        summary.applied.push({ from: phrase, to: target, count: hits });
      }
    }

    if (merge) {
      let i = 1;
      while (i < words.length) {
        const prev = words[i - 1];
        const next = words[i];
        const prevText = String(prev.word ?? "").trim();
        const nextText = String(next.word ?? "").trim();
        const attachPunct =
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(prevText) &&
          /^[._-][A-Za-z0-9]/.test(nextText);
        const dotThenWord =
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(prevText) &&
          /^[._-]$/.test(nextText) &&
          i + 1 < words.length &&
          /^[A-Za-z0-9]/.test(String(words[i + 1].word ?? ""));
        if (attachPunct) {
          prev.word = `${prevText}${nextText}`;
          prev.end = next.end;
          if (next.probability != null) {
            prev.probability = Math.min(Number(prev.probability ?? 1), Number(next.probability));
          }
          words.splice(i, 1);
          summary.merged += 1;
          continue;
        }
        if (dotThenWord) {
          const following = words[i + 1];
          prev.word = `${prevText}${nextText}${String(following.word ?? "").trim()}`;
          prev.end = following.end;
          if (following.probability != null) {
            prev.probability = Math.min(Number(prev.probability ?? 1), Number(following.probability));
          }
          words.splice(i, 2);
          summary.merged += 1;
          continue;
        }
        i += 1;
      }
    }

    segment.words = words;
    segment.text = replaceInSegmentText(segment.text, replacements);
    if (words.length) {
      segment.start = Number(words[0].start ?? segment.start ?? 0);
      segment.end = Number(words[words.length - 1].end ?? segment.end ?? 0);
    }
    summary.wordsAfter += words.length;
  }

  const words = (transcript.segments ?? []).flatMap((segment) => segment.words ?? []);
  if (words.length) {
    transcript.text = replaceInSegmentText(
      words.map((word) => String(word.word ?? "").trim()).join(" "),
      [],
    );
  }
  return summary;
}

export function fixTranscript(dir, project, options = {}) {
  const file = options.file
    ? resolveProjectFile(dir, options.file)
    : resolveMember(dir, project.transcript ?? "transcript.json");
  if (!project.transcript && !options.file) {
    throw new Error("No transcript set. Run: cwmeditor transcribe <dir>");
  }
  if (!fs.existsSync(file)) throw new Error(`Transcript not found: ${file}`);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const fullBackup = path.join(path.dirname(file), "transcript.full.json");
  let backup = null;
  if (!fs.existsSync(fullBackup)) {
    fs.copyFileSync(file, fullBackup);
    backup = fullBackup;
  }
  const summary = applyTranscriptFixes(raw, {
    replacements: options.replacements ?? [],
    merge: options.merge !== false,
  });
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
  return { transcript: file, fullBackup: backup, ...summary };
}
