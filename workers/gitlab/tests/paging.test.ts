// Paging: the next page comes from GitLab's link header, read strictly, and a next page that is
// named but cannot be read fails rather than passing for the last page.
import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service";
import { call } from "iii-effect";
import { test } from "vitest";

import { apiGet, listMrs } from "../src/contracts.ts";
import { gitlab, mergeRequest, ok } from "./fixtures.ts";

const URL_BASE = "https://gitlab.example.com/api/v4/merge_requests";

const withLink = (link: string) =>
  gitlab({ ...ok([mergeRequest]), headers: { Link: link } });

const nextPageFor = async (link: string, page?: number) => {
  const { run } = withLink(link);
  const result = await run(call(listMrs, page === undefined ? {} : { page }));
  return result;
};

test("only a rel of exactly next names the next page, among others in one rel", async () => {
  const archive = await nextPageFor(`<${URL_BASE}?page=2>; rel="next-archive"`);
  assert.ok(archive._tag === "Success");
  assert.equal(archive.success.next_page, null);
  const among = await nextPageFor(`<${URL_BASE}?page=2>; rel="prev next"`);
  assert.ok(among._tag === "Success");
  assert.equal(among.success.next_page, 2);
});

test("a comma inside a quoted parameter does not hide the rel after it", async () => {
  const result = await nextPageFor(
    `<${URL_BASE}?page=1>; rel="first", <${URL_BASE}?page=2>; title="a, b"; rel="next"`
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page, 2);
});

test("a next page named but unreadable fails instead of reading as the last page", async () => {
  const cases = [
    [`<${URL_BASE}?cursor=eyJpZCI6MX0>; rel="next"`, undefined],
    [`<${URL_BASE}?id_after=40>; rel="next"`, undefined],
    [`<${URL_BASE}?page=abc>; rel="next"`, undefined],
    [`<${URL_BASE}?page=0>; rel="next"`, undefined],
    [`<${URL_BASE}?page=3>; rel="next"`, 3],
    [`<${URL_BASE}?page=2; rel="next"`, undefined],
    [`<${URL_BASE}?page=2>; title="unclosed; rel="next"`, undefined],
  ] as const;
  const results = await Promise.all(
    cases.map(async ([link, page]) => await nextPageFor(link, page))
  );
  for (const [index, result] of results.entries()) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
      cases[index]?.[0]
    );
  }
});

test("a hostile link header is read in one pass and refused", async () => {
  const result = await nextPageFor("<".repeat(65_536));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test("only the first rel parameter of an entry counts", async () => {
  const result = await nextPageFor('<notes?page=2>; rel=prev; REL="next"');
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page, null);
});

test("a broken entry anywhere invalidates the whole header", async () => {
  const next = '<notes?page=2>; rel="next"';
  const last = '<notes?page=9>; rel="last"';
  const links = [
    `<notes?page=2; rel="next", ${last}`,
    `${next}, <notes?page=3, ${last}`,
    `${next}, <notes?page=9>; rel=`,
    `<notes?page=2>; rel="next,", ${last}`,
    `${next}, <notes?page=9>; =last`,
    `${next}, <notes?page=9>`,
    `${next}, <//gitlab.example.com:bad/>; rel=last`,
    `${next}, <notes?page=4>; rel=next`,
    "<notes?page=2&page=4>; rel=next",
  ];
  const results = await Promise.all(
    links.map(async (link) => await nextPageFor(link))
  );
  for (const [index, result] of results.entries()) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
      links[index]
    );
  }
});

test("empty link elements and a later empty rel leave the first relation intact", async () => {
  const next = '<notes?page=7>; rel=next; rel=""';
  const linked = await nextPageFor(`, <notes?page=1>; rel=prev, , ${next}, ,`);
  assert.ok(linked._tag === "Success");
  assert.equal(linked.success.next_page, 7);
  const empty = await nextPageFor(", ,");
  assert.ok(empty._tag === "Success");
  assert.equal(empty.success.next_page, null);
});

test("a full default page without a next link offers the following page", async () => {
  const { run } = gitlab({
    ...ok(Array.from({ length: 20 }, () => mergeRequest)),
    headers: { Link: "</items?page=1>; rel=first" },
  });
  const result = await run(call(listMrs, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page, 2);
});

test("numbered links accept the contract's full positive integer range", async () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const result = await nextPageFor(`<notes?page=${maximum}>; rel=next`);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page, maximum);
  const unsafe = await nextPageFor(`<notes?page=${maximum + 1}>; rel=next`);
  assert.ok(
    unsafe._tag === "Failure" && unsafe.failure instanceof UnexpectedAnswer
  );
});

test("a full page at the last representable number cannot signal completion", async () => {
  const { run } = gitlab(ok([mergeRequest]));
  const result = await run(
    call(listMrs, { page: Number.MAX_SAFE_INTEGER, per_page: 1 })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test.each([
  { headers: { "X-Next-Page": "2", "X-Per-Page": "1" }, next: 2 },
  { headers: { "X-Next-Page": "7" }, next: 7 },
  { headers: { "X-Per-Page": "1" }, next: 2 },
  { headers: { "X-Per-Page": "1", "X-Next-Page": "" }, next: 2 },
  { headers: { "X-Per-Page": "2", "X-Next-Page": "" }, next: null },
  {
    headers: { Link: "</items?page=4>; rel=next", "X-Next-Page": "2" },
    next: 4,
  },
  {
    headers: { Link: "</items?page=1>; rel=first", "X-Next-Page": "5" },
    next: 5,
  },
])(
  "a request for two items respects the server's paging headers %j",
  async ({ headers, next }) => {
    const { run, sent } = gitlab({ ...ok([mergeRequest]), headers });
    const result = await run(call(listMrs, { per_page: 2 }));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.next_page, next);
    assert.equal(sent[0]?.query?.per_page, "2");
  }
);

test.each([
  { "X-Next-Page": "1" },
  { "X-Next-Page": "2, 3" },
  { "X-Next-Page": "9007199254740992" },
  { "X-Per-Page": "0" },
  { "X-Per-Page": "invalid" },
  { Link: "</items?cursor=abc>; rel=next", "X-Next-Page": "2" },
])("unusable paging metadata fails the page %j", async (headers) => {
  const { run } = gitlab({ ...ok([mergeRequest]), headers });
  const result = await run(call(listMrs, { per_page: 2 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test("the raw API keeps its existing response headers", async () => {
  const { run } = gitlab({
    ...ok([]),
    headers: {
      Link: "</items?page=2>; rel=next",
      "X-Next-Page": "2",
      "X-Per-Page": "1",
    },
  });
  const result = await run(call(apiGet, { path: "/api/v4/issues" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.headers, {
    link: "</items?page=2>; rel=next",
  });
});
