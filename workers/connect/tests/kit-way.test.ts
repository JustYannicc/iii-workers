// What the kit tells connect of a function the service has no tool of its own for, what a caller
// hears where the account's agents use the tools and the function does not go through them, and how a
// function with both ways finds the account's.
import assert from "node:assert/strict";

import { Effect, Layer, Result, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { test } from "vitest";

import type { RequestRefused } from "../src/contracts.ts";
import { registerService, request, UnknownService } from "../src/contracts.ts";
import { requestRefused, wasNotAsked, wasNotSent } from "../src/failures.ts";
import { defineService, serviceFailures, suites } from "../src/kit.ts";
import type { ServiceFunctions } from "../src/kit.ts";
import { say, suiteNameOf } from "../src/said.ts";
import { ServiceUnavailable } from "../src/service-contract.ts";
import { byRoute, onItsWay, Route } from "../src/tool-kit.ts";

const described = suites.google({
  base_url: "https://notes.example.com",
  id: "notes",
  limits: "none",
  name: "Notes",
  scopes: [],
});
const LISTED = "test-worker::pages::list";
const GET = "test-worker::pages::get";
const exceptGet = { allBut: [GET], of: Effect.succeed([LISTED, GET]) };

const asking = (id: string) =>
  defineFunction({
    description: "Reads something.",
    error: Schema.Union(serviceFailures),
    id,
    input: Schema.Struct({}),
    output: Schema.Struct({}),
    readOnly: true,
  });

/** What connect was told of a request made in the function `id`, and what its caller got. */
const askedBy = async (
  id: string,
  withoutTool: ServiceFunctions["withoutTool"],
  answer: Effect.Effect<void, RequestRefused> = Effect.void
) => {
  const notes = defineService(described, { withoutTool });
  const told: unknown[] = [];
  const contract = asking(id);
  const world = serve(
    implement(contract, () =>
      notes.send({ method: "GET", path: "/pages" }).pipe(Effect.as({}))
    ),
    implement(request, ({ instead_of_tools }) => {
      told.push(instead_of_tools);
      return answer.pipe(
        Effect.as({ account: "work", body: {}, labels: [], status: 200 })
      );
    })
  ).pipe(Layer.provideMerge(testLayer({})));
  const result = await Effect.runPromise(
    call(contract, {}).pipe(Effect.result, Effect.provide(world))
  );
  return { result, told };
};

test("the kit registers only the named functions without a tool, including a list given by exclusion", async () => {
  const examples = [
    [[LISTED], [LISTED]],
    [exceptGet, [LISTED]],
    [[], []],
    [undefined, undefined],
  ] as const;
  await Promise.all(
    examples.map(async ([withoutTool, expected]) => {
      const registered: unknown[] = [];
      const notes = defineService(described, { withoutTool });
      const connect = serve(
        implement(registerService, (description) =>
          Effect.sync(() => {
            registered.push(
              "without_tool" in description
                ? description.without_tool
                : undefined
            );
            return { service: description.id, sign_in_url: "" };
          })
        )
      );
      await Effect.runPromise(
        waitFor("the service description", () => registered.length > 0).pipe(
          Effect.provide(
            notes.registered.pipe(
              Layer.provide(connect),
              Layer.provide(testLayer())
            )
          )
        )
      );
      assert.deepEqual(registered, [expected]);
    })
  );
});

test("a function says why it asks the API: it has no tool, or the tools may be turned off", async () => {
  const why = { function: LISTED, reason: "no_tool" };
  // Connect looks itself whether they are.
  const off = { reason: "tools_off" };
  const cases = [
    [LISTED, [LISTED], why],
    [`${LISTED}::describe`, [LISTED], why],
    [LISTED, exceptGet, why],
    ["test-worker::pages::get", [LISTED], off],
    ["test-worker::pages::get", exceptGet, off],
    [LISTED, undefined, undefined],
  ] as const;
  await Promise.all(
    cases.map(async ([id, listed, expected]) => {
      const { result, told } = await askedBy(id, listed);
      assert.ok(Result.isSuccess(result), id);
      assert.deepEqual(told, [expected], `${id} ${JSON.stringify(listed)}`);
    })
  );
});

test("where agents use the tools, a function that does not is told so in plain words", async () => {
  const { result } = await askedBy(
    "test-worker::pages::get",
    [LISTED],
    requestRefused(
      say("tools.only-tools", { service: suiteNameOf({ id: "google" }) })
    )
  );
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.match(result.failure.message, /own tools on this account/u);
  assert.match(result.failure.message, /Trying again does not help/u);
  // So that no worker says of a change that it may have been made.
  assert.ok(wasNotSent(result.failure));
});

test("a function with both ways goes the account's, and nowhere while connect does not say", async () => {
  const way = byRoute({
    api: () => Effect.succeed("api"),
    tools: () => Effect.succeed("tools"),
  });
  const asked: (string | undefined)[] = [];
  const says = {
    away: Effect.fail(
      new ServiceUnavailable({ reason: "it is away", service: "notes" })
    ),
    home: Effect.succeed({}),
    // As the kit has it while connect has just started and nobody registered the service yet.
    "not known": Effect.die(
      new UnknownService({ known: [], service: "notes" })
    ),
    unread: Effect.succeed({ agents_use: "unknown" as const }),
    work: Effect.succeed({ agents_use: "tools" as const }),
  };
  const isSaid = (account: string): account is keyof typeof says =>
    Object.hasOwn(says, account);
  const service = {
    find: (
      account = "home"
    ): Effect.Effect<
      { readonly agents_use?: "tools" | "unknown" },
      ServiceUnavailable
    > => {
      asked.push(account);
      return says[isSaid(account) ? account : "home"];
    },
    id: "notes",
  };
  const goes = async (account: string | undefined) =>
    await Effect.runPromise(
      way.pipe(
        onItsWay(service, account),
        Effect.match({
          onFailure: (failure) =>
            wasNotAsked(failure) ? "try again" : failure._tag,
          onSuccess: (went) => went,
        })
      )
    );
  assert.equal(await goes("work"), "tools");
  assert.equal(await goes("home"), "api");
  assert.equal(await goes(undefined), "api");
  assert.equal(await goes("away"), "try again");
  assert.equal(await goes("not known"), "try again");
  assert.equal(await goes("unread"), "try again");
  assert.equal(asked.length, 6);
  // What was decided around it stands, and nobody is asked again.
  const inside = way.pipe(
    onItsWay(service, "home"),
    Effect.provideService(Route, "tools")
  );
  assert.equal(await Effect.runPromise(inside), "tools");
  assert.equal(asked.length, 6);
});
