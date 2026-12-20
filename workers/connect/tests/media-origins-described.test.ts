// What a description may say in api.media_origins, and which door a request to one goes through:
// judged as connect judges a registration, a declared entry and a request, with no service reached.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { judge } from "../src/declared-entries.ts";
import { suites } from "../src/kit.ts";
import { whyNotMedia } from "../src/media.ts";
import { sayingOf } from "../src/said.ts";
import { whyNot } from "../src/services.ts";

const google = suites.google({
  base_url: "https://photospicker.googleapis.com",
  id: "google-photos",
  name: "Google Photos",
  scopes: ["https://www.googleapis.com/auth/photospicker.mediaitems.readonly"],
});
const photos: Service = {
  ...google,
  api: { ...google.api, media_origins: ["https://lh3.googleusercontent.com"] },
};

const picked = {
  answer: "base64",
  media: { origin: "https://lh3.googleusercontent.com" },
  method: "GET",
  params: { item: "AF1QipPickedItem=d" },
  path: "/ppa/{+item}",
  service: "google-photos",
} as const;

/** Which of connect's phrases refuses the description with these media origins, if one does. */
const refusal = (origins: readonly string[]) => {
  const said = whyNot({
    ...photos,
    api: { base_url: "https://photos.example.com", media_origins: origins },
  });
  return said === undefined ? undefined : sayingOf(said).id;
};

test("a description's media origins are exact HTTPS origins, a few, and not base_url's own", () => {
  assert.equal(refusal(["https://lh3.googleusercontent.com"]), undefined);
  for (const origin of [
    "http://127.0.0.1:3111",
    "http://localhost:3111",
    // check-public: allow-next-line a loopback literal that registration must reject
    "https://127.0.0.1",
    // check-public: allow-next-line a private literal that registration must reject
    "https://10.1.2.3",
    // check-public: allow-next-line a link-local literal that registration must reject
    "https://169.254.169.254",
    // check-public: allow-next-line a public IP literal that registration must reject
    "https://1.1.1.1",
    // check-public: allow-next-line a synthetic local name that registration must reject
    "https://media.internal",
    "https://media.example.com:8443",
    "https://media.example.com/lr",
    "https://media.example.com/",
    // check-public: allow-next-line a user in an origin, which the test needs refused
    "https://user@media.example.com",
    "https://*.example.com",
    "https://Media.example.com",
    // check-public: allow-next-line a trailing dot in an origin, which the test needs refused
    "https://media.example.com.",
    // check-public: allow-next-line a documentation-range IPv6 address, which the test needs refused
    "https://[2001:db8::1]",
    "media.example.com",
  ]) {
    assert.ok(refusal([origin]) !== undefined, origin);
  }
  assert.equal(
    refusal(["http://media.example.com"]),
    "services.unsafe-address"
  );
  assert.equal(refusal(["https://photos.example.com"]), "media.is-base-url");
  assert.equal(
    refusal(["https://a.example.com", "https://a.example.com"]),
    "media.twice"
  );
  assert.equal(
    refusal([1, 2, 3, 4, 5].map((n) => `https://m${n}.example.com`)),
    "media.most"
  );
  const key = whyNot({
    api: {
      base_url: "https://api.example.com",
      media_origins: ["https://media.example.com"],
    },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    connecting: { key_from: { url: "https://api.example.com/keys" } },
    id: "keyed",
    name: "Keyed",
  });
  assert.equal(
    key === undefined ? undefined : sayingOf(key).id,
    "media.oauth-only"
  );
});

/** A declared entry of the service, under `id`, whose one media origin is `origin`. */
const declaredEntry = (id: string, origin: string) => ({
  description: {
    ...photos,
    api: { base_url: "https://api.example.com", media_origins: [origin] },
    id,
  },
  owner: "photos",
});

test("a declared service's media origin is held to a host on the internet, as base_url is", () => {
  const [far, near] = judge(
    [
      declaredEntry("far", "https://media.example.com"),
      // check-public: allow-next-line a made-up host of a local network, which the test needs refused
      declaredEntry("near", "https://media.home.arpa"),
    ],
    false
  );
  assert.equal(far?.reason, undefined);
  assert.equal(near?.reason, "address_not_public");
});

test("a media request goes through connect::request alone, never the door no observer sees", () => {
  const said = whyNotMedia(photos, picked, true);
  assert.equal(
    said === undefined ? undefined : sayingOf(said).id,
    "media.plain-door"
  );
  assert.equal(whyNotMedia(photos, picked, false), undefined);
});

test("a service cannot combine media origins with discovered targets", () => {
  const said = whyNot({
    ...photos,
    api: {
      ...photos.api,
      discovered: {
        bounds: {
          address_group: 1,
          host: String.raw`^([0-9a-f-]+)\.([0-9a-f]{32})\.example\.com$`,
          private_if: "/owned",
          same_group: 2,
        },
        cache_seconds: 300,
        from: { path: "/servers" },
        id: "/id",
        items: "",
        token: "/token",
        uri: "/uri",
        uris: "/connections",
      },
    },
  });
  assert.ok(said);
  assert.equal(sayingOf(said).id, "media.not-with-discovered");
});

test("a media request cannot carry a content type or select another destination", () => {
  for (const extra of [
    { site: "store.example.com" },
    { target: "server" },
    {
      sign: {
        account_id: "123456789012",
        origin: "files",
        role: "Reader",
        wait_seconds: 5,
      },
    },
  ]) {
    const said = whyNotMedia(photos, { ...picked, ...extra }, false);
    assert.ok(said);
    assert.equal(sayingOf(said).id, "media.one-place");
  }
  const content = whyNotMedia(
    photos,
    { ...picked, content_type: "image/png" },
    false
  );
  assert.ok(content);
  assert.equal(sayingOf(content).id, "media.nothing-sent");
});

test("a stored media origin must still be a public HTTPS name at request time", () => {
  const origin = "http://localhost:3111";
  const stored = { ...photos, api: { ...photos.api, media_origins: [origin] } };
  const said = whyNotMedia(stored, { ...picked, media: { origin } }, false);
  assert.ok(said);
  assert.equal(sayingOf(said).id, "media.no-such-origin");
});
