import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const word = () => randomBytes(6).toString("hex");

export const mint = () => {
  const run = word();
  // Prompt text, a person-like name, a session id and a secret-shaped value.
  const canaries = {
    run,
    prompt: `proof canary prompt ${run} about the lighthouse`,
    name: `Wilhelmina Quarterfold ${run.slice(0, 4)}`,
    session: `sess_${word()}${word()}`,
    secret: `sk-proof-${word()}${word()}`,
  };

  return canaries;
};

// Forms a leak can take: raw, lower-cased, URL-encoded, base64 (three alignments), hex.
const forms = (value: string) => {
  const out = new Set([value, value.toLowerCase(), encodeURIComponent(value)]);
  out.add(Buffer.from(value).toString("hex"));
  for (let shift = 0; shift < 3; shift += 1) {
    const b64 = Buffer.from(`${"x".repeat(shift)}${value}`).toString("base64");
    // Drop the chars that depend on the prefix and the padding tail.
    out.add(b64.slice(Math.ceil((shift * 4) / 3) + 1, -4));
  }
  // The distinctive token alone catches truncation and re-wording.
  const token = /[0-9a-f]{8,}/u.exec(value)?.[0];
  if (token !== undefined) {
    out.add(token);
  }
  return [...out].filter((f) => f.length >= 8);
};

const walk = (folder: string, files: string[] = []) => {
  const st = statSync(folder);
  if (st.isDirectory()) {
    for (const entry of readdirSync(folder)) {
      walk(path.join(folder, entry), files);
    }
  } else if (st.isFile()) {
    files.push(folder);
  }
  return files;
};

export const scan = (runDir: string, canaries: Record<string, string>) => {
  const needles = Object.entries(canaries)
    .filter(([key]) => key !== "run")
    .flatMap(([key, value]) => forms(value).map((form) => ({ key, form })));
  const files = walk(runDir);
  const hits = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file).toString("latin1");
    for (const { key, form } of needles) {
      if (text.includes(form)) {
        hits.add(`${path.relative(runDir, file)}: ${key}`);
      }
    }
  }
  return { files: files.length, forms: needles.length, leaks: [...hits] };
};
