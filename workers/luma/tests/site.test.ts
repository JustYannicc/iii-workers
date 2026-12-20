// Where the site web-sessions drives lives: luma.com, or for a proof a stand-in on this machine,
// never another public host.
import assert from "node:assert/strict";

import { test } from "vitest";

import { feed, service, web } from "../src/service.ts";
import { originFrom } from "../src/site.ts";

test("LUMA_SITE_ORIGIN moves the site only to a loopback stand-in", () => {
  assert.deepEqual(originFrom(undefined), {
    ignored: undefined,
    origin: "https://luma.com",
  });
  assert.deepEqual(originFrom("http://127.0.0.1:4719"), {
    ignored: undefined,
    origin: "http://127.0.0.1:4719",
  });
  assert.deepEqual(originFrom("http://localhost:8080"), {
    ignored: undefined,
    origin: "http://localhost:8080",
  });
  for (const elsewhere of [
    "https://luma.example.com",
    "http://127.0.0.1.example.com:80",
    "http://0.0.0.0:80",
    "https://127.0.0.1:443",
    "http://localhost:80/path",
  ]) {
    assert.deepEqual(originFrom(elsewhere), {
      ignored: elsewhere,
      origin: "https://luma.com",
    });
  }
});

test("Luma leads with the guest sign-in and gives the two keys their own instructions", () => {
  assert.equal(web.service.auth.type, "web_session");
  for (const way of [service, feed]) {
    assert.equal(way.service.connecting?.part_of, web.service.id);
    assert.notEqual(way.service.connecting?.key_from?.how, undefined);
  }
});
