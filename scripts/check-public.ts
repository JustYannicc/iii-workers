// Fail when a tracked file holds something that points at one particular machine or person:
// a tailnet name or address, a home directory, a private key.
//   pnpm check:public
import { execFileSync } from "node:child_process";

const patterns = [
  String.raw`[a-z0-9-]+\.ts\.net`,
  String.raw`\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+\b`,
  String.raw`/Users/[A-Za-z]`,
  String.raw`/home/[a-z]`,
  String.raw`BEGIN [A-Z ]*PRIVATE KEY`,
];

let found = "";
try {
  found = execFileSync(
    "git",
    [
      "grep",
      "-nIE",
      patterns.join("|"),
      "--",
      ".",
      ":!pnpm-lock.yaml",
      ":!scripts/check-public.ts",
    ],
    { encoding: "utf-8" }
  );
} catch {
  // git grep exits 1 when nothing matches, which is the result we want.
}

if (found !== "") {
  console.error("This repository is public. These lines look private:\n");
  console.error(found);
  process.exit(1);
}
