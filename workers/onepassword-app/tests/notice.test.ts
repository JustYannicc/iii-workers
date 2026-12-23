// The window's own script is not run here: it would appear on somebody's screen.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { beforeAll, test } from "vitest";

import { noticeArguments } from "../src/notice.ts";

const SITES = [
  "shop.example.com",
  "-x.example.com",
  "-e.example.com",
  '".example.com',
];
const onMac = process.platform === "darwin";
const shown: string[] = [];

beforeAll(() => {
  const script = "on run argv\nreturn item 1 of argv\nend run";
  for (const site of onMac ? SITES : []) {
    const [flag = "", , ...rest] = noticeArguments(site);
    shown.push(
      execFileSync("/usr/bin/osascript", [flag, script, ...rest], {
        encoding: "utf-8",
      }).trim()
    );
  }
});

test.runIf(onMac)(
  "a site is shown as it is, never read as an option or as script",
  () => {
    assert.deepEqual(shown, SITES);
  }
);
