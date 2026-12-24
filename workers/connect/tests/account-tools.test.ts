// The command-line tools on an account's row: which account each belongs to, what the row says, and
// that a search for a tool finds its service.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import type { ToolInUse } from "../ui/src/page-lists.ts";
import { catalogue } from "../ui/src/service-list.ts";
import { searchServices } from "../ui/src/service-search.ts";
import { installations, installed } from "../ui/src/state.ts";
import type { Account } from "../ui/src/suites.ts";
import { brokenRule } from "./sentence-rule.ts";
import { answers, keyAccount, listed, service } from "./service-answers.ts";

const tool = (
  name: string,
  account = "work",
  works = true,
  of = "gitlab"
): ToolInUse => ({ account, name, service: of, works });
const account = (label: string, more: Partial<Account> = {}): Account => ({
  ...keyAccount("gitlab", label),
  identity: { id: label, name: `${label}@example.com` },
  named: true,
  proof: "proved",
  ...more,
});

/** Every account's lines about its tools, by the account's name. */
const said = (
  tools: readonly ToolInUse[],
  accounts: readonly Account[] = [account("work"), account("home")]
) => {
  const { rows } = catalogue(
    { ...listed, accounts, services: [service("gitlab", "GitLab", "key")] },
    [],
    [],
    undefined,
    undefined,
    [],
    [],
    tools
  );
  return Object.fromEntries(
    rows.flatMap(({ suites }) =>
      suites.flatMap((suite) =>
        accountsFrom(suite).map(({ about = [], id }) => [
          id,
          about.filter((line) => line.includes("command-line")),
        ])
      )
    )
  );
};

test("a tool is named on the one account it uses, and nowhere else", () => {
  assert.deepEqual(said([tool("glab")]), {
    home: [],
    work: ["Also used by the command-line tool glab."],
  });
  assert.deepEqual(
    said([tool("glab", "gone"), tool("glab", "work", true, "elsewhere")]),
    { home: [], work: [] }
  );
});

test("several tools share a line, and one that fails is left out", () => {
  assert.deepEqual(said([tool("glab"), tool("lab")]).work, [
    "Also used by the command-line tools glab and lab.",
  ]);
  assert.deepEqual(said([tool("glab"), tool("lab", "work", false)]).work, [
    "Also used by the command-line tool glab.",
  ]);
  assert.deepEqual(said([tool("glab", "work", false)]).work, []);
});

test("an account signed out, or without the service, names no tool", () => {
  assert.deepEqual(
    said(
      [tool("glab"), tool("glab", "home")],
      [
        account("work", { status: "needs_sign_in" }),
        account("home", { services: [] }),
      ]
    ),
    { home: [], work: [] }
  );
});

test("the lines keep to the words the page uses", () => {
  const { work = [] } = said([tool("glab"), tool("lab")]);
  assert.equal(work.length, 1);
  assert.deepEqual(
    work.filter((line) => brokenRule(line) !== undefined),
    []
  );
});

test("searching for a tool finds the service whose account it uses", () => {
  const { rows } = catalogue(
    listed,
    [],
    [],
    undefined,
    undefined,
    [],
    [],
    [tool("seek", "exa-2", true, "exa")]
  );
  assert.deepEqual(
    searchServices(rows, "SEEK").map(({ name }) => name),
    ["Exa"]
  );
});

test.each([
  ["an older connect, which says nothing of tools", {}, []],
  ["connect", { tools: [tool("glab")] }, [tool("glab")]],
])("the page takes the list of %s", async (_case, more, tools) => {
  const reply = answers([]);
  const registry = fakeConsole((id, payload) =>
    id === "connect::connections::list"
      ? { workers: [], ...more }
      : reply(id, payload)
  ).registry();
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  const read = registry.get(installations);
  registry.dispose();
  assert.deepEqual([read.failed, read.apps, read.tools], [false, [], tools]);
});
