// The console page: its state (ui/src/state.ts) read as atoms over an in-memory console client,
// and its files served to the console by consolePage, as the console asks for them.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { Effect, Layer, Option, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, consolePage, testLayer, uiContent } from "iii-effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";

import manifest from "../package.json" with { type: "json" };
import { accounts, checkRole, markProduction } from "../ui/src/state.ts";

const listing = (production: boolean) => ({
  accounts: [
    {
      account_id: "123456789012",
      account_name: "Sandbox",
      production,
      roles: ["ReadOnly"],
    },
  ],
  default: null,
  refreshed_at: "2026-01-01T00:00:00.000Z",
  sign_in: "work",
});

await test("the accounts are read, and read again when a mark changes anywhere", async () => {
  let production = false;
  const console = fakeConsole(() => listing(production));
  const registry = console.registry();
  registry.mount(accounts);
  const first = await Effect.runPromise(
    AtomRegistry.getResult(registry, accounts)
  );
  assert.equal(first.accounts[0]?.production, false);
  production = true;
  await console.fire("aws::production::set");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true })
  );
  assert.equal(after.accounts[0]?.production, true);
});

await test("the accounts are read again when a call found an account's roles changed", async () => {
  let production = false;
  const console = fakeConsole(() => listing(production));
  const registry = console.registry();
  registry.mount(accounts);
  await Effect.runPromise(AtomRegistry.getResult(registry, accounts));
  production = true;
  await console.fire("aws::on-accounts-changed");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true })
  );
  assert.equal(after.accounts[0]?.production, true);
});

/** The account a check asks about, as the page sends it. */
const askedAccount = Schema.decodeUnknownOption(
  Schema.Struct({ aws_account: Schema.String })
);

await test("each account's access check keeps its own answer", async () => {
  const console = fakeConsole((_id, payload) => {
    const asked = Option.match(askedAccount(payload), {
      onNone: () => "",
      onSome: (each) => each.aws_account,
    });
    return {
      ran: {
        account_id: asked,
        account_name: asked,
        production: false,
        role: "ReadOnly",
        sign_in: "work",
      },
      text: [],
      works: asked === "123456789012",
    };
  });
  const registry = console.registry();
  const first = checkRole("123456789012");
  const second = checkRole("111122223333");
  registry.mount(first);
  registry.mount(second);
  registry.set(first, { aws_account: "123456789012", role: "ReadOnly" });
  registry.set(second, { aws_account: "111122223333", role: "ReadOnly" });
  const [one, two] = await Effect.runPromise(
    Effect.all([
      AtomRegistry.getResult(registry, first),
      AtomRegistry.getResult(registry, second),
    ])
  );
  assert.equal(one.works, true);
  assert.equal(two.works, false);
});

await test("marking an account that is not assigned fails with the contract's ChooseTarget", async () => {
  const console = fakeConsole(() => {
    throw typedFailure("aws::production::set", {
      _tag: "ChooseTarget",
      reason: "No AWS account 555555555555 is assigned to this sign-in.",
    });
  });
  const registry = console.registry();
  registry.mount(markProduction);
  registry.set(markProduction, {
    aws_account_id: "555555555555",
    production: true,
  });
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, markProduction))
  );
  assert.equal(error._tag, "ChooseTarget");
});

await test("consolePage hands the console the built page, and refuses any other path", async () => {
  const dist = await mkdtemp(path.join(tmpdir(), "aws-ui-"));
  await writeFile(path.join(dist, "page.js"), "export default () => {}");
  await writeFile(path.join(dist, "styles.css"), "");
  const worker = consolePage(pathToFileURL(`${dist}/`)).pipe(
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const contract = uiContent(manifest.name);
  const { page, other } = await Effect.runPromise(
    Effect.gen(function* readPage() {
      return {
        other: yield* Effect.flip(call(contract, { path: "aws/x.js" })),
        page: yield* call(contract, { path: "aws/page.js" }),
      };
    }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(page, {
    content: "export default () => {}",
    content_type: "text/javascript",
  });
  assert.equal(other._tag, "UiAssetMissing");
});
