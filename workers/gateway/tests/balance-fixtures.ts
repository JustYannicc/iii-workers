import assert from "node:assert/strict";

import { FIXTURE_NOW } from "./fixtures.ts";

// The proxy names an account's file after its email; these stand in for such names.
export const FILES = ["claude-first-person.json", "claude-second-person.json"];

const claude = (
  index: string,
  file: string,
  utilization: number,
  resetIn: number,
  weight?: number
) => {
  const account = {
    auth_index: index,
    disabled: false,
    email: `${index}@example.com`,
    id: file,
    name: file,
    path: `/data/auths/${file}`,
    provider: "claude",
    quota: {
      observed_at: new Date(FIXTURE_NOW - 60_000).toISOString(),
      signals: {
        "Anthropic-Ratelimit-Unified-7d-Reset": String(
          Math.floor(FIXTURE_NOW / 1000) + resetIn
        ),
        "Anthropic-Ratelimit-Unified-7d-Status": "allowed",
        "Anthropic-Ratelimit-Unified-7d-Utilization": String(utilization),
      },
    },
    status: "active",
    unavailable: false,
  };
  return weight === undefined ? account : { ...account, weight };
};

// A has 20% left and resets in an hour; B has 80% left and resets in a day: 86 and 14.
export const list = (weights: readonly (number | undefined)[] = []) => ({
  files: [
    claude("aaaaaa1111111111", FILES[0] ?? "", 0.8, 3600, weights[0]),
    claude("bbbbbb2222222222", FILES[1] ?? "", 0.2, 86_400, weights[1]),
  ],
});

export const noFileName = (text: string) => {
  for (const fragment of [...FILES, "@example.com", "/data/auths/"]) {
    assert.equal(text.includes(fragment), false, `${fragment} leaked`);
  }
};
