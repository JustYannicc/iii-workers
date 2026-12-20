import assert from "node:assert/strict";

import { Service } from "connect/contracts";
import { Schema } from "effect";
import { test } from "vitest";

import { service } from "../src/service.ts";

test("Connections explains who can use a Spotify Personal app", () => {
  const { connecting } = Schema.decodeUnknownSync(Service)(service.service);
  const app = connecting?.app_from;
  assert.equal(app?.url, "https://developer.spotify.com/dashboard");
  const how = app?.how ?? "";
  assert.match(how, /Personal tier.*owner.*Spotify Premium.*automatically/u);
  assert.match(how, /select the app.*User Management/u);
  assert.match(how, /up to five other users.*exact Spotify email address/u);
});
