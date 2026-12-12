import assert from "node:assert/strict";

import { claudeSpent } from "./fixtures.ts";

export const CODE = "one-time-code-that-must-not-leak";
export const REDIRECT = `http://localhost:54545/callback?code=${CODE}&state=st-1`;
export const HOME_PATH = "/srv/cli-proxy-api/auths";

export const noFileNameOrCode = (text: string) => {
  assert.equal(text.includes(claudeSpent.name), false, text);
  assert.equal(text.includes(CODE), false, text);
  assert.equal(text.includes(HOME_PATH), false, text);
};
