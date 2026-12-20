import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { call } from "iii-effect";
import { describe, test } from "vitest";

import { viewCommit, viewPipeline } from "../src/contracts.ts";
import { gitlab, job, ok, pipeline } from "./fixtures.ts";

const commit = {
  author_name: "Ada",
  id: "abcdef",
  short_id: "abc",
  title: "Fix",
};
const diff = {
  deleted_file: false,
  diff: "",
  new_file: false,
  new_path: "a",
  old_path: "a",
  renamed_file: false,
};
const next = (page: number) => `</items?page=${page}>; rel="next"`;

describe.each(["jobs", "diffs"])("reading all %s", (kind) => {
  const jobs = kind === "jobs";
  const suffix = jobs ? "/jobs" : "/diff";
  const read = async (
    answer: (page: number) => {
      count: number;
      link?: string;
      headers?: Record<string, string>;
    }
  ) => {
    const pages: number[] = [];
    const { run } = gitlab(({ path, query }) => {
      if (!path.endsWith(suffix)) {
        return ok(jobs ? pipeline : commit);
      }
      const page = Number(query?.page);
      pages.push(page);
      const { count, link, headers } = answer(page);
      const rows = Array.from({ length: count }, () => (jobs ? job : diff));
      return {
        ...ok(rows),
        headers: link === undefined ? (headers ?? {}) : { link },
      };
    });
    const result = await run(
      jobs
        ? call(viewPipeline, { pipeline_id: 900, project: "42" }).pipe(
            Effect.map((value) => ({
              count: value.jobs.length,
              more: value.more_jobs,
            }))
          )
        : call(viewCommit, { project: "42", sha: "abc" }).pipe(
            Effect.map((value) => ({
              count: value.diffs.length,
              more: value.more_diffs,
            }))
          )
    );
    return { pages, result };
  };

  test("a server with a smaller page size can send a next page and then omit it", async () => {
    const { pages, result } = await read((page) => {
      if (page === 1) {
        return { count: 1, headers: { "X-Next-Page": "4", "X-Per-Page": "1" } };
      }
      return { count: page === 4 ? 1 : 0, headers: { "X-Per-Page": "1" } };
    });
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 2, more: false });
    assert.deepEqual(pages, [1, 4, 5]);
  });

  test("a full page without a link can have another item", async () => {
    const { pages, result } = await read((page) => ({
      count: page === 1 ? 100 : 1,
    }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 101, more: false });
    assert.deepEqual(pages, [1, 2]);
  });

  test("a link on page one need not be repeated on a full second page", async () => {
    const { pages, result } = await read((page) =>
      page === 1
        ? { count: 100, link: next(2) }
        : { count: page === 2 ? 100 : 1 }
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 201, more: false });
    assert.deepEqual(pages, [1, 2, 3]);
  });

  test("a full tenth page without a link leaves more possible", async () => {
    const { pages, result } = await read((page) =>
      page === 10 ? { count: 100 } : { count: 100, link: next(page + 1) }
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 1000, more: true });
    assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  test("a short page can name page seven and a full page seven needs a probe", async () => {
    const { pages, result } = await read((page) =>
      page === 1
        ? { count: 1, link: next(7) }
        : { count: page === 7 ? 100 : 0, link: "</items?page=1>; rel=first" }
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 101, more: false });
    assert.deepEqual(pages, [1, 7, 8]);
  });

  test("empty link entries do not hide the page GitLab names", async () => {
    const { pages, result } = await read((page) =>
      page === 1
        ? { count: 1, link: `, </items?page=1>; rel=first, , ${next(3)},` }
        : { count: 1 }
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 2, more: false });
    assert.deepEqual(pages, [1, 3]);
  });

  test("only the first relation on each link decides whether to read on", async () => {
    const { pages, result } = await read((page) =>
      page === 1
        ? { count: 1, link: `${next(3)}; rel=prev` }
        : { count: 1, link: "</items?page=4>; rel=prev; rel=next" }
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { count: 2, more: false });
    assert.deepEqual(pages, [1, 3]);
  });

  test("a malformed header fails the read even on a full page", async () => {
    const { pages, result } = await read(() => ({
      count: 100,
      link: '<items?page=2; rel="next", <items?page=9>; rel="last"',
    }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
    );
    assert.deepEqual(pages, [1]);
  });
});
