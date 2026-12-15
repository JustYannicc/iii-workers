// No worker or field may join the list of settings that still need help.
import { execFileSync } from "node:child_process";

import { Schema } from "effect";

import pending from "./settings-pending.json" with { type: "json" };

const Pending = Schema.Record(Schema.String, Schema.Array(Schema.String));
type Entries = typeof Pending.Type;

export const addedSettings = (before: Entries, after: Entries) =>
  Object.entries(after).flatMap(([worker, fields]) => {
    const existing = new Set(before[worker]);
    return fields.flatMap((field) =>
      existing.has(field) ? [] : [`${worker}.${field}`]
    );
  });

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf-8" }).trim();

if (import.meta.main) {
  const [flag, ref] = process.argv.slice(2);
  if (flag !== "--since" || ref === undefined || ref === "") {
    throw new Error("Usage: node scripts/settings-pending.ts --since <ref>");
  }
  const file = "scripts/settings-pending.json";
  const base = git("merge-base", ref, "HEAD");
  if (git("ls-tree", "--name-only", base, "--", file)) {
    const before = Schema.decodeUnknownSync(Schema.fromJsonString(Pending))(
      git("show", `${base}:${file}`)
    );
    const added = addedSettings(before, pending);
    if (added.length > 0) {
      throw new Error(
        `Give these settings titles and descriptions instead of adding them to ${file}: ${added.join(", ")}`
      );
    }
  }
}
