import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMember, save } from "./project.mjs";
import { run } from "./util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function toList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value)
    .split(/[|,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export async function transcribe(
  dir,
  project,
  { model = "base", device = "auto", prompt = "", glossary = null, language = "en", keepFull = false } = {},
) {
  const master = resolveMember(dir, project.master.audio ?? project.master.video);
  const outFile = path.join(dir, "transcript.json");
  const script = path.join(here, "transcribe.py");

  const incoming = toList(glossary);
  const stored = toList(project.glossary);
  const terms = [...new Set([...stored, ...incoming])];
  if (terms.length) project.glossary = terms;
  const promptTerms = [...new Set([...terms, ...toList(prompt)])].join(", ");

  const args = [
    script, master,
    "--out", outFile,
    "--model", model,
    "--device", device,
    "--language", language,
  ];
  if (promptTerms) {
    args.push("--prompt", toList(prompt).join(", "));
    args.push("--glossary", terms.join(", "));
  }

  if (keepFull && fs.existsSync(outFile)) {
    fs.copyFileSync(outFile, path.join(dir, "transcript.full.json"));
  }

  const { stderr } = await run("python", args, { stream: !process.env.CWMEDITOR_QUIET });

  project.transcript = "transcript.json";
  save(dir, project);

  let full = null;
  if (keepFull) {
    full = path.join(dir, "transcript.full.json");
    fs.copyFileSync(outFile, full);
  }
  return {
    transcript: outFile,
    fullTranscript: full,
    glossary: terms,
    backend: stderr.trim().split("\n").pop() ?? "",
  };
}
