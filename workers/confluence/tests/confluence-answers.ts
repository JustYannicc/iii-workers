// Confluence answering each look-up in the shape its reference documents, about the things
// tests/examples.ts names, and the worker on it with approval-gate standing in. What is sent is
// kept as `<method> <path>`, the site's prefix left out.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import type { Given } from "atlassian";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Schema } from "effect";
import { Effect, Layer, Option, Predicate } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { served } from "../src/functions.ts";
import { MORE_SCOPES, SCOPES } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { unlisted } from "./documented.ts";
import {
  DRAFT_TEXT,
  FIELD,
  OPTION,
  PAGE_TEXT,
  PLAIN_ID,
  PICTURE,
  ROW,
} from "./examples.ts";
import { cleared, signedGate } from "./signed-gate.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};
const PREFIX = `/ex/confluence/${SITE.id}/wiki`;
const V1 = "/rest/api";
const V2 = "/api/v2";

type Query = Readonly<Record<string, string>>;
/** What stands at a path; a list narrowed by its query says how. */
type Held = Schema.Json | ((query: Query) => Schema.Json);

const SPACE_ID = "65537";
const thing = (id: string, title: string) => ({
  id,
  ownerId: "u-2",
  parentId: "100",
  spaceId: SPACE_ID,
  status: "current",
  title,
  version: { authorId: "u-2", createdAt: "2026-12-01", number: 4 },
});
const many = (count: number) => ({
  results: Array.from({ length: count }, (_, at) => ({ id: String(at) })),
});
const storage = (value: string) => ({
  storage: { representation: "storage", value },
});
/** One right of an old restriction: its people and its groups. */
const restricted = (
  user: readonly Schema.Json[],
  group: readonly Schema.Json[]
) => ({
  restrictions: {
    group: { limit: 200, results: group },
    user: { limit: 200, results: user },
  },
});
const COMMENT = {
  body: storage("<p>Looks fine</p>"),
  pageId: "101",
  version: { authorId: "u-2", number: 4 },
};

const TYPES = {
  "101": "page",
  "102": "page",
  "103": "page",
  "201": "blogpost",
  "301": "whiteboard",
  "401": "database",
  "501": "folder",
  "901": "embed",
};

const entry = (operation: string, principalId: string, type: string) => ({
  operation,
  principal: { principalId, principalType: type },
});
/** Who is on a thing's list: one of them when asked for by id. */
const permissions = (query: Query): Schema.Json => {
  const asked = query["principal-id"];
  if (asked === "u-1") {
    return { results: [entry("update", "u-1", "user")] };
  }
  return {
    results:
      asked === undefined
        ? [entry("update", "u-2", "user"), entry("read", "g-1", "group")]
        : [],
  };
};

/** A page as it is, with what the examples say its text holds. */
export const PAGE = { ...thing("101", "Roof"), body: storage(PAGE_TEXT) };

/** The same with nothing in it but a paragraph. */
const PLAIN = { ...PAGE, body: storage("<p>Dry</p>"), id: PLAIN_ID };

const about = (place: string, id: string, under: number) => ({
  [`${V2}/${place}/${id}`]: { ...PAGE, id },
  [`${V2}/${place}/${id}/classification-level`]: {
    id: "l-1",
    name: "Internal",
  },
  [`${V2}/${place}/${id}/direct-children`]: many(under),
  [`${V2}/${place}/${id}/permissions`]: permissions,
  [`${V2}/${place}/${id}/restriction-state`]: { state: "VIEW_RESTRICTED" },
});

/** The files and the properties of a page or a post. */
const looksOf = (place: string, id: string) => ({
  [`${V2}/${place}/${id}/attachments`]: {
    results: [{ fileId: PICTURE, id: "att7", title: "roof.png" }],
  },
  [`${V2}/${place}/${id}/properties/9001`]: {
    id: "9001",
    key: "emoji-title-published",
    value: "1f3e1",
    version: { number: 2 },
  },
});

/** What Confluence holds about everything the examples name. */
export const THERE = {
  [`${V2}/databases/401/fields`]: {
    results: [
      { id: FIELD.task, name: "Task", settings: { richText: true } },
      {
        id: FIELD.state,
        name: "State",
        settings: {
          options: [
            { id: OPTION.open, label: "Open" },
            { id: OPTION.wet, label: "Wet" },
          ],
        },
      },
      { id: FIELD.count, name: "Count" },
      { id: FIELD.done, name: "Done" },
      { id: FIELD.due, name: "Due" },
    ],
  },
  [`${V2}/databases/401/entries/${ROW}`]: {
    databaseId: "401",
    id: ROW,
    values: {
      [FIELD.count]: { type: "number", value: "2" },
      [FIELD.done]: { type: "checkbox", value: false },
      [FIELD.due]: { type: "date", value: null },
      [FIELD.state]: {
        type: "select",
        value: [{ id: OPTION.open, label: "Open" }],
      },
      [FIELD.task]: { plain: "Mend", type: "text" },
    },
  },
  ...looksOf("blogposts", "201"),
  ...looksOf("pages", "101"),
  ...about("blogposts", "201", 0),
  ...about("databases", "401", 0),
  ...about("embeds", "901", 0),
  ...about("folders", "501", 3),
  ...about("pages", "101", 3),
  [`${V2}/blogposts/${PLAIN_ID}`]: PLAIN,
  [`${V2}/pages/${PLAIN_ID}`]: PLAIN,
  ...about("slides", "1101", 0),
  ...about("whiteboards", "301", 0),
  [`${V1}/content/101/state`]: {
    contentState: { color: "#ff7452", id: 1, name: "Rough draft" },
  },
  [`${V1}/content/901/restriction/byOperation`]: {
    read: restricted([], [{ id: "g-1", name: "editors" }]),
    update: restricted([{ accountId: "u-2", displayName: "Bentley" }], []),
  },
  [`${V1}/group/by-id`]: { id: "g-1", name: "editors", type: "group" },
  [`${V1}/search`]: ({ cql }: Query): Schema.Json =>
    cql === "id = 1101"
      ? {
          results: [
            {
              content: { id: "1101", type: "slide" },
              resultGlobalContainer: { title: "Engineering" },
              title: "Roof",
            },
          ],
        }
      : { results: [], totalSize: 42 },
  [`${V1}/space/ENG/settings`]: { contentMode: "standard" },
  [`${V1}/space/ENG/theme`]: { themeKey: "dark" },
  [`${V1}/template/t-1`]: {
    description: "For anything",
    labels: [{ name: "old" }],
    name: "Old notes",
    space: { key: "ENG", name: "Engineering" },
    templateId: "t-1",
  },
  [`${V1}/user`]: ({ accountId }: Query) => ({
    accountId: accountId ?? "",
    displayName: accountId === "u-1" ? "Ada Lovelace" : "Bentley",
  }),
  [`${V2}/attachments/att7`]: {
    id: "att7",
    mediaType: "image/png",
    pageId: "101",
    title: "roof.png",
  },
  [`${V2}/classification-levels`]: [
    { id: "l-1", name: "Internal" },
    { id: "l-2", name: "Secret" },
  ],
  [`${V2}/content/convert-ids-to-types`]: { results: TYPES },
  [`${V2}/footer-comments/601`]: COMMENT,
  [`${V2}/footer-comments/601/children`]: many(2),
  [`${V2}/inline-comments/701`]: {
    ...COMMENT,
    id: "701",
    resolutionStatus: "open",
  },
  [`${V2}/inline-comments/701/children`]: many(0),
  [`${V2}/pages/101/descendants`]: many(2),
  [`${V2}/pages/101/versions/2`]: { createdAt: "2026-12-01T10:00:00.000Z" },
  [`${V2}/pages/102`]: thing("102", "Plans"),
  [`${V2}/pages/102/direct-children`]: many(2),
  [`${V2}/pages/103`]: {
    ...thing("103", "Attic draft"),
    body: storage(DRAFT_TEXT),
    status: "draft",
  },
  [`${V2}/space-roles`]: {
    results: [
      { description: "Can read", id: "r-1", name: "Viewer" },
      { description: "Can do all", id: "r-2", name: "Admin" },
    ],
  },
  [`${V2}/spaces`]: {
    results: [
      { id: "65538", key: "DOCS", name: "Documentation" },
      { id: SPACE_ID, key: "ENG", name: "Engineering" },
    ],
  },
  [`${V2}/spaces/${SPACE_ID}`]: {
    homepageId: "100",
    id: SPACE_ID,
    key: "ENG",
    name: "Engineering",
    status: "current",
  },
  [`${V2}/spaces/${SPACE_ID}/classification-level/default`]: {
    id: "l-3",
    name: "Public",
  },
  [`${V2}/spaces/${SPACE_ID}/permissions`]: {
    results: [
      {
        id: "77",
        operation: { key: "delete", targetType: "page" },
        principal: { id: "g-1", type: "group" },
      },
    ],
  },
  [`${V2}/spaces/${SPACE_ID}/role-assignments`]: (query: Query) => ({
    results: query["principal-id"] === "g-1" ? [{ roleId: "r-2" }] : [],
  }),
  [`${V2}/tasks/801`]: {
    assignedTo: "u-2",
    body: storage("<span>Paint the door</span>"),
    pageId: "101",
    status: "incomplete",
  },
} satisfies Readonly<Record<string, Held>>;

/** The one request that is no GET and only asks: which kinds of things some ids are. */
const LOOKS = `POST ${V2}/content/convert-ids-to-types`;

/** What of `sent` changes something. */
export const changes = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET ") && one !== LOOKS);

/** One call as an agent makes it: whether the person allowed it, and what Confluence holds then. */
export interface Asked {
  readonly contract: FunctionSpec<Given, unknown, unknown>;
  readonly input: Given;
  readonly allowed: boolean;
  /** Whether the person saw the gate's card alone, not the whole call. */
  readonly onlyTheCard?: boolean;
  readonly there: Readonly<Record<string, Held>>;
  /** What it answers the change: nothing, unless a function written by hand reads it. */
  readonly answers?: Schema.Json;
}

const FROM_AGENT = { metadata: { __harness_session: "s_1" } };

const sites = Layer.mergeAll(
  settings.of({
    default_site: "",
    due_limit: 1000,
    event_accounts: [],
    event_attempts: 5,
    page_size: 25,
    poll_seconds: 60,
  }),
  Layer.succeed(
    SiteLookup,
    SiteLookup.of({
      list: () => Effect.succeed([SITE]),
      resolve: () => Effect.succeed({ account: "work", site: SITE }),
    })
  ),
  Layer.succeed(
    TenantLookup,
    TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
  )
);

/** What Confluence answers a change made by a function written by hand, which reads it. */
export const MADE = {
  id: "109",
  spaceId: SPACE_ID,
  status: "current",
  title: "Made",
  ...COMMENT,
  resolutionStatus: "open",
  results: [{ id: "att9", title: "drip.txt", version: { number: 1 } }],
};

const isAsked = (held: Held): held is (query: Query) => Schema.Json =>
  Predicate.isFunction(held);

/**
 * Makes each call in turn on one worker, for an account that was `granted` everything unless given, and gives what came of it and what was sent. A path Confluence does not hold is its 404.
 */
export const make = async (
  calls: readonly Asked[],
  granted?: readonly string[]
) => {
  const gate = signedGate();
  let there: Asked["there"] = {};
  let answers: Schema.Json = null;
  let sent: string[] = [];
  let requests: Pick<Sent, "method" | "path" | "query">[] = [];
  const answer = ({ method, path, query }: Sent) => {
    const asked = path.replace(PREFIX, "");
    const request = `${method} ${asked}`;
    sent.push(request);
    requests.push({ method, path: asked, query: query ?? {} });
    if (method !== "GET" && request !== LOOKS) {
      return { body: answers, status: 200 };
    }
    if (unlisted({ method, path: asked, query }) !== undefined) {
      return { body: { message: "Not one of its values" }, status: 400 };
    }
    const { [asked]: held } = there;
    if (held === undefined) {
      return { body: { message: "Not found" }, status: 404 };
    }
    return { body: isAsked(held) ? held(query ?? {}) : held, status: 200 };
  };
  const { run } = withConnect(
    Layer.mergeAll(served.pipe(Layer.provide(sites)), serve(gate.consume)),
    answer,
    {
      account: { scopes: [...(granted ?? [...SCOPES, ...MORE_SCOPES])] },
      caller: { worker: "harness" },
    }
  );
  const all = await run(
    Effect.all(
      calls.map((each) =>
        Effect.gen(function* makes() {
          ({ answers = null, there } = each);
          sent = [];
          requests = [];
          cleared(gate);
          if (each.allowed) {
            const { contract, input, onlyTheCard = false } = each;
            if (onlyTheCard) {
              gate.allow(contract, input, "s_1");
            } else {
              gate.allowShownWhole(contract, input, "s_1");
            }
          }
          const result = yield* Effect.result(
            call(each.contract, each.input, FROM_AGENT)
          );
          return { requests, result, sent };
        })
      )
    )
  );
  assert.ok(all._tag === "Success", JSON.stringify(all));
  return all.success;
};
