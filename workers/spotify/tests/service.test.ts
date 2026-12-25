import assert from "node:assert/strict";

import { Service } from "connect/contracts";
import { Schema } from "effect";
import { test } from "vitest";

import { service } from "../src/service.ts";

test("Connections says what Spotify does not allow, then who can use the app", () => {
  const { connecting } = Schema.decodeUnknownSync(Service)(service.service);
  const app = connecting?.app_from;
  assert.equal(app?.url, "https://developer.spotify.com/dashboard");
  const how = app?.how ?? "";
  assert.match(
    how,
    /^Spotify does not let AI models or agents read its content/u
  );
  assert.match(how, /owner needs Spotify Premium/u);
  assert.match(
    how,
    /User Management.*up to five other people.*exact Spotify email address/u
  );
});
