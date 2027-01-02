// A watch reads the API by itself on an account whose agents use the service's own tools, so what it
// may ask for is held to the letter: a request that asks for more is no watch's.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { request } from "../src/contracts.ts";
import { isWatchRequest, WATCH_REQUESTS } from "../src/watch-requests.ts";

type Input = typeof request.input.Type;

const at = (id: string, base: string) => ({ api: { base_url: base }, id });
const mail = at("gmail", "https://gmail.googleapis.com");
const look: Input = {
  instead_of_tools: { reason: "watch" },
  method: "GET",
  params: { id: "m1" },
  path: "/gmail/v1/users/me/messages/{id}",
  query: { fields: "internalDate,labelIds", format: "minimal" },
  service: "gmail",
};

test("the watches there are, and no other: a new one is read by a person first", () => {
  assert.deepEqual(
    WATCH_REQUESTS.map(({ path, service }) => `${service} ${path}`),
    [
      "gmail /gmail/v1/users/me/profile",
      "gmail /gmail/v1/users/me/history",
      "gmail /gmail/v1/users/me/messages/{id}",
      "google-drive /drive/v3/changes/startPageToken",
      "google-drive /drive/v3/changes",
      "google-calendar /calendar/v3/calendars/{calendarId}/events",
    ]
  );
  // Every one names the fields it wants, so none answers what people wrote.
  assert.ok(WATCH_REQUESTS.every(({ fixed }) => fixed.fields !== undefined));
});

test("a watch's own request is one, whatever says where the last look ended", () => {
  assert.ok(isWatchRequest(mail, look));
  const [, history] = WATCH_REQUESTS;
  assert.ok(
    isWatchRequest(mail, {
      method: "GET",
      path: "/gmail/v1/users/me/history",
      query: { ...history?.fixed, pageToken: "p2", startHistoryId: "100" },
      service: "gmail",
    })
  );
});

test("anything more, anywhere, makes it another request", () => {
  const others: readonly Partial<Input>[] = [
    { query: { fields: "internalDate,labelIds,snippet", format: "minimal" } },
    { query: { format: "minimal" } },
    { query: {} },
    { query: { ...look.query, format: "full" } },
    { query: { ...look.query, q: "from:ada" } },
    { path: "/gmail/v1/users/me/messages/m1", params: {} },
    { path: "/gmail/v1/users/me/drafts/{id}" },
    { params: { id: "m1", more: "x" } },
    { params: {} },
    { method: "POST" },
    { body: {} },
    { headers: { range: "bytes=0-9" } },
    { answer: "base64" },
  ];
  for (const other of others) {
    assert.ok(
      !isWatchRequest(mail, { ...look, ...other }),
      JSON.stringify(other)
    );
  }
  assert.ok(!isWatchRequest(at("photos", mail.api.base_url), look));
  assert.ok(!isWatchRequest(at("gmail", "https://mail.example.com"), look));
});
