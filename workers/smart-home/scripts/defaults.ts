// Writes the README's list of defaults from the settings: `node scripts/defaults.ts` in this
// worker's folder.
import { readFileSync, writeFileSync } from "node:fs";

import { defaultsMarkdown, END, START } from "../src/defaults-doc.ts";

const path = new URL("../README.md", import.meta.url);
const readme = readFileSync(path, "utf-8");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start === -1 || end === -1) {
  throw new Error(`README.md has no ${START} … ${END} section`);
}
writeFileSync(
  path,
  `${readme.slice(0, start)}${defaultsMarkdown()}${readme.slice(end + END.length)}`
);
