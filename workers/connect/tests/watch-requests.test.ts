// A watch reads the API by itself on an account whose agents use the service's own tools, so what it
// may ask for is held to the letter: a request that asks for more is no watch's.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import {
  boundOf,
  findAccount,
  findService,
  saveAccount,
  services,
} from "../src/accounts.ts";
import { chooseAgentsWay, NEVER_CHOSEN } from "../src/agents-way.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import type { request } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { isWatchRequest, WATCH_REQUESTS } from "../src/watch-requests.ts";
import { both, inWorld } from "./agents-world.ts";

type Input = typeof request.input.Type;

const at = (id: string, base: string) => ({ api: { base_url: base }, id });
const mail = at("gmail", "https://gmail.googleapis.com");
const calendar = at("google-calendar", "https://www.googleapis.com");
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
      "gmail /gmail/v1/users/me/history",
      "gmail /gmail/v1/users/me/threads/{id}",
      "google-drive /drive/v3/changes/startPageToken",
      "google-drive /drive/v3/changes",
      "google-calendar /calendar/v3/calendars/{calendarId}/events",
      "google-calendar /calendar/v3/calendars/{calendarId}/events/{eventId}",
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

const oneEvent = {
  instead_of_tools: { reason: "watch" },
  method: "GET",
  params: { calendarId: "primary", eventId: "e1" },
  path: "/calendar/v3/calendars/{calendarId}/events/{eventId}",
  query: {
    fields:
      "status,start,end,updated,recurrence,attendees(responseStatus,self)",
  },
  service: "google-calendar",
} as const;
const threadHistory = {
  instead_of_tools: { reason: "watch" },
  method: "GET",
  path: "/gmail/v1/users/me/history",
  query: {
    fields:
      "historyId,nextPageToken,history(id,messagesAdded(message(id,threadId,labelIds)),messagesDeleted(message(id,threadId)))",
    startHistoryId: "100",
  },
  service: "gmail",
} as const;
const oneThread = {
  ...look,
  path: "/gmail/v1/users/me/threads/{id}",
  query: { fields: "messages(id,labelIds)", format: "minimal" },
};

for (const [service, input] of [
  [calendar, oneEvent],
  [mail, threadHistory],
  [mail, oneThread],
] as const) {
  test(`only the watch's exact GET passes at ${input.path}`, () => {
    assert.ok(isWatchRequest(service, input));
    const others: readonly Partial<Input>[] = [
      { query: { ...input.query, fields: `${input.query.fields},summary` } },
      { query: { ...input.query, pageToken: "p2" } },
      { path: `${input.path}/other` },
      { params: { other: "id" } },
      { method: "POST" },
      { body: {} },
    ];
    for (const other of others) {
      assert.ok(
        !isWatchRequest(service, { ...input, ...other }),
        JSON.stringify(other)
      );
    }
  });
}

test("a thread watch cannot ask for whole messages", () => {
  assert.ok(
    !isWatchRequest(mail, {
      ...oneThread,
      query: { ...oneThread.query, format: "full" },
    })
  );
});

test("on the tools, only the marked, limited look reaches Calendar", async () => {
  const sent: string[] = [];
  const ask = (input: Input) =>
    requestLive.handler(input).pipe(
      Effect.provideService(PinnedOwners, { [calendar.id]: calendar.id }),
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "worker" as const, name: calendar.id }),
      }),
      Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
        await Promise.resolve();
        sent.push(new Request(url, init).url);
        return Response.json({ status: "cancelled" });
      })
    );
  await inWorld(
    Effect.gen(function* calendarWatch() {
      yield* both;
      const service = { ...(yield* findService("dates")), ...calendar };
      yield* services.set(service.id, service);
      const record = yield* findAccount("google", "main");
      const { account_id } = record;
      assert.ok(account_id !== undefined);
      yield* saveAccount({
        ...record,
        on: { ...record.on, [service.id]: boundOf(service) },
      });
      yield* chooseAgentsWay(
        { ...record, account_id },
        { ...NEVER_CHOSEN, agents_use: "tools" },
        "2026-12-29T12:00:00.000Z"
      );
      const { instead_of_tools, query, ...read } = oneEvent;
      const others: readonly Input[] = [
        read,
        { ...read, instead_of_tools: { reason: "tools_off" } },
        { ...read, query },
        { ...read, instead_of_tools },
        { ...oneEvent, query: { fields: `${query.fields},summary` } },
      ];
      for (const other of others) {
        const failure = yield* ask(other).pipe(Effect.flip);
        assert.equal(failure._tag, "RequestRefused");
      }
      assert.deepEqual(sent, []);
      assert.equal((yield* ask(oneEvent)).status, 200);
      assert.deepEqual(sent, [
        `${calendar.api.base_url}/calendar/v3/calendars/primary/events/e1?${new URLSearchParams(query).toString()}`,
      ]);
    })
  );
});
