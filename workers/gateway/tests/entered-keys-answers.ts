// Made-up answers of the proxy about the API keys entered there, for the tests that look for traces of one.
import type { Answer } from "./harness.ts";

/** Made up. Nothing else in these tests has eight letters in a row in common with one of them. */
export const KEYS = {
  codex: "Wm3Kd8-Vt0Yb5Hc-codexmade",
  gemini: "Zq4Xw8-1Rk0pLm5-gemmade",
  native: "Jn6Ps2-9Fg7Tc3x-nativemade",
  relay: 'Bv1Hy7-"quoted"\\5Ld-relaymade',
};
export const HOST = "relay-of-somebody.invalid";
const ADDRESS = `https://${HOST}/v1`;

const used = (success: number, failed: number) => ({
  failed,
  recent_requests: [{ failed, success, time: "10:00-10:10" }],
  success,
});

export const answered = {
  codex: { [`|${KEYS.codex}`]: used(3, 1) },
  gemini: { [`|${KEYS.gemini}`]: used(0, 0) },
  "gemini-interactions": {
    [`${ADDRESS}|${KEYS.native}`]: used(12, 0),
    [`|${KEYS.native}`]: used(5, 2),
  },
  // A service somebody named after its address.
  [`${ADDRESS}|${KEYS.relay}`]: { [`${ADDRESS}|${KEYS.relay}`]: used(7, 0) },
};

/** What cannot be counted, and the status the call notes. */
export const unreadable: readonly (readonly [
  what: string,
  answer: Answer,
  status: number | undefined,
])[] = [
  ["broken", { text: JSON.stringify(answered).slice(0, -40) }, 200],
  [
    "of another shape",
    { text: JSON.stringify({ keys: Object.values(KEYS) }) },
    200,
  ],
  ["an error", { status: 500, text: JSON.stringify(answered) }, 500],
  [
    "a refusal that names a key",
    { status: 403, text: JSON.stringify({ error: KEYS.gemini }) },
    403,
  ],
  ["not there", { status: 404, text: "404 page not found" }, 404],
  ["unreachable", "unreachable", undefined],
];
