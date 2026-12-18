import assert from "node:assert/strict";

import { test } from "vitest";

import { listenerDeadline, parseLsof } from "./lsof.ts";

// Held loopback socket on macOS, with identifying fields replaced.
const columns =
  "COMMAND   PID        USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME\n";
const row =
  "node 123 tester 12u  IPv4 0x123456789abcdef0      0t0  TCP 127.0.0.1:56152 (LISTEN)\n";
const held = columns + row;
const ipv6 = "node 123 tester 13u IPv6 12345 0t0 TCP [::1]:56152 (LISTEN)\n";

test.each([4999, 5000, 5001])(
  "cleanup lsof closes after %i ms before its timer runs",
  (elapsed) => {
    let now = 42_000;
    const onClose = listenerDeadline(56_152, 5000, () => now);
    now += elapsed;
    assert.equal(
      onClose(1, "", false),
      elapsed < 5000 ? "free" : "inconclusive"
    );
  }
);

test.each([
  [1, "", "", "free"],
  [0, held, "", "occupied"],
  [0, held.replace("127.0.0.1", "192.0.2.5"), "", "occupied"],
  [0, held.replace("127.0.0.1", "*"), "", "occupied"],
  [0, columns + ipv6, "", "occupied"],
  [0, held + ipv6, "", "occupied"],
  [0, "", "", "inconclusive"],
  [null, "", "", "inconclusive"],
  [2, "", "", "inconclusive"],
  [1, "", "lsof: warning", "inconclusive"],
  [1, "\n", "", "inconclusive"],
  [1, held, "", "inconclusive"],
  [0, held, "lsof: warning", "inconclusive"],
  [0, columns, "", "inconclusive"],
  [0, row, "", "inconclusive"],
  [0, `${held}unexpected\n`, "", "inconclusive"],
  [0, held.slice(0, -1), "", "inconclusive"],
  [0, held.replace("LISTEN", "ESTABLISHED"), "", "inconclusive"],
  [0, held.replace("56152", "56153"), "", "inconclusive"],
  [0, held.replace("127.0.0.1", "999.0.0.1"), "", "inconclusive"],
  [0, held.replace("IPv4", "IPv6"), "", "inconclusive"],
] as const)("lsof observation %#", (status, stdout, stderr, expected) => {
  assert.equal(parseLsof(56_152, status, stdout, stderr), expected);
});
