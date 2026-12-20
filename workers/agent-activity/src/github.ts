import { Effect } from "effect";
import { call } from "iii-effect";

import { within } from "./contracts.ts";
import type { Contribution, Coverage, Item, Window } from "./contracts.ts";
import type { Scope } from "./settings.ts";
import { checks, pulls, view } from "./stock.ts";

const options = { timeout: "3 seconds" } as const;
const limit = 10;
type Pull = (typeof pulls.output.Type)["value"][number];

const checkActivity = (
  repo: string,
  number: number,
  author: string,
  url: string,
  window: Window
) =>
  Effect.gen(function* checkOutcomes() {
    const groups = new Map<string, Item>();
    const result = yield* Effect.result(
      call(checks, { repo, number }, options)
    );
    if (result._tag === "Failure") {
      return { items: [], missing: true, limited: false };
    }
    let missing = false;
    for (const check of result.success.value.rows) {
      const pending = check.bucket === "pending";
      if (!pending && check.bucket !== "fail" && check.bucket !== "cancel") {
        continue;
      }
      const at = Date.parse(
        (pending ? check.startedAt : check.completedAt) ?? ""
      );
      if (!Number.isFinite(at) || at < 0) {
        missing = true;
        continue;
      }
      if (within(window, at)) {
        const id = `${url}/checks/${check.bucket}/${at}`;
        groups.set(id, {
          source: "github",
          id,
          check_count: (groups.get(id)?.check_count ?? 0) + 1,
          at,
          kind: "checks",
          ...(pending
            ? ({ outcome: "waiting", waiting_on: "checks" } as const)
            : ({ outcome: "failed" } as const)),
          evidence: {
            function_id: "github::pr::checks",
            author,
            url: `${url}/checks`,
          },
        });
      }
    }
    return {
      items: [...groups.values()],
      missing,
      limited: result.success.value.limited,
    };
  });

const project = (scope: Scope, pull: Pull, window: Window) =>
  Effect.gen(function* projectPull() {
    const { number } = pull;
    const repo = scope.repo.toLowerCase();
    const author = scope.author.toLowerCase();
    const url = `https://github.com/${repo}/pull/${number}`;
    const items: Item[] = [];
    const created = Date.parse(pull.createdAt);
    if (
      pull.author.login.toLowerCase() !== author ||
      !Number.isFinite(created)
    ) {
      return { items, missing: true, limited: false };
    }
    if (within(window, created)) {
      items.push({
        source: "github",
        id: `${url}/opened`,
        at: created,
        kind: "opened",
        outcome: "opened",
        evidence: { function_id: "github::pr::list", author, url },
      });
    }
    if (pull.state === "MERGED") {
      const detail = yield* Effect.result(
        call(view, { repo, number }, options)
      );
      if (detail._tag === "Failure") {
        return { items, missing: true, limited: false };
      }
      const merged = detail.success.value;
      const at = Date.parse(merged.mergedAt);
      if (
        merged.number !== number ||
        merged.state !== "MERGED" ||
        merged.author.login.toLowerCase() !== author ||
        !Number.isFinite(at)
      ) {
        return { items, missing: true, limited: false };
      }
      if (within(window, at)) {
        items.push({
          source: "github",
          id: `${url}/merged`,
          at,
          kind: "merged",
          outcome: "merged",
          evidence: { function_id: "github::pr::view", author, url },
        });
      }
    }
    if (pull.state !== "OPEN") {
      return { items, missing: false, limited: false };
    }
    const ci = yield* checkActivity(repo, number, author, url, window);
    return { ...ci, items: [...items, ...ci.items] };
  });

const search = (scope: Scope, window: Window) =>
  Effect.gen(function* searchPulls() {
    const since = new Date(window.from).toISOString().slice(0, 10);
    const page = yield* call(
      pulls,
      { ...scope, state: "all", limit, search: `updated:>=${since}` },
      options
    );
    const projected = yield* Effect.forEach(
      page.value.slice(0, limit),
      (pull) => project(scope, pull, window),
      { concurrency: 5 }
    );
    return {
      items: projected.flatMap((row) => row.items),
      limited: page.value.length >= limit,
      rowLimit: projected.some((row) => row.limited),
      missing: projected.some((row) => row.missing),
    };
  }).pipe(Effect.result);

export const github = (scopes: readonly Scope[], window: Window) =>
  Effect.gen(function* githubActivity() {
    const results = yield* Effect.forEach(
      scopes,
      (scope) => search(scope, window),
      { concurrency: 2 }
    );
    const successful = results.flatMap((result) =>
      result._tag === "Success" ? [result.success] : []
    );
    const items = successful.flatMap((result) => result.items);
    const finish = (
      status: Coverage["status"],
      reason: Coverage["reason"]
    ): Contribution => ({
      items,
      coverage: { source: "github", status, reason },
    });
    if (scopes.length === 0) {
      return finish("unknown", "not_configured");
    }
    if (successful.some((result) => result.rowLimit)) {
      return finish("partial", "row_limit");
    }
    if (successful.length !== results.length) {
      return finish(
        successful.length === 0 ? "unknown" : "partial",
        "unavailable"
      );
    }
    if (successful.some((result) => result.limited)) {
      return finish("partial", "page_limit");
    }
    if (successful.some((result) => result.missing)) {
      return finish("partial", "missing_details");
    }
    // GitHub search has no completeness marker. The stock response identifies
    // the author, never the actor who merged it.
    return finish("partial", "search_limited");
  });
