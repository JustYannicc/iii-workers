// A stand-in service with an input that is for one person, and what its worker, the person on the page
// and connect do with it: for the tests of inputs asked for ahead.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  CurrentInvocation,
  implement,
  memoryState,
  serve,
} from "iii-effect";
import type { Recognition } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { storedAccount } from "../src/accounts.ts";
import { inputChanged, request } from "../src/contracts.ts";
import type { OAuthService, ServiceInput } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { askInputLive } from "../src/input-ask.ts";
import { setInputLive } from "../src/input-functions.ts";
import { aheadSecret } from "../src/input-names.ts";
import { registerServiceLive } from "../src/services.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

export const provider = await startProvider();
export const FOR_BO = "the-password-for-bo-01";
export const FOR_ADA = "the-password-for-ada-1";
export const BO = { id: "1002", name: "Bo Lee (bo@example.com)" };
export const ADA = { id: "1001", name: "Ada Lovelace (ada@example.com)" };
export const KEPT = aheadSecret("tasks", "main", "password");
/** What changes one user, whom its path names. */
const PATH = "/api/users/{user}";
/** What makes one, whom nothing but the body names. */
export const NEW = "/api/users";
/** The same where the service takes the request and drops the connection. */
export const LOST = "/api/dropped";

export const password: ServiceInput = {
  fills: [
    { path: PATH, pointers: ["/password"], whom: "user" },
    { path: NEW, pointers: ["/password"], whom: "/primaryEmail" },
    { path: LOST, pointers: ["/password"], whom: "/primaryEmail" },
  ],
  for_whom: true,
  kind: "text",
  label: "New password",
  name: "password",
  once: true,
};
export const certificate: ServiceInput = {
  fills: [{ path: PATH, pointers: ["/certificate"] }],
  kind: "text",
  label: "Your certificate",
  name: "certificate",
  once: true,
};
/** One for nobody that stays when a request took it. */
const signature: ServiceInput = {
  fills: [{ path: PATH, pointers: ["/signature"] }],
  kind: "text",
  label: "Your signature",
  name: "signature",
};
/** The stand-in service: a password that is for one person, and two inputs for nobody. */
export const tasks: OAuthService = {
  ...provider.service,
  api: { ...provider.service.api, inputs: [password, certificate, signature] },
};

/** Runs `effect` as if `worker` called it. */
export const as =
  (worker: string, recognised: Recognition = "recognised") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed(recognised),
      within: undefined,
    });

/** Another connect: what it does right before the next write of an account. */
interface Elsewhere {
  onWrite: (() => void) | undefined;
  /** The engine's state does not answer for the notes of what connect keeps. */
  notesDown: boolean;
}
const isOfAccounts = Schema.is(
  Schema.Struct({ scope: Schema.Literal("connect.accounts") })
);
const isOfNotes = Schema.is(
  Schema.Struct({ scope: Schema.Literal("connect.inputs-kept") })
);

export const world = () => {
  const told: (typeof inputChanged.input.Type)["status"][] = [];
  const state = memoryState();
  const elsewhere: Elsewhere = { notesDown: false, onWrite: undefined };
  const made = makeWorld(
    { caller: { worker: "connect" } },
    ({ functionId, payload }, proceed) =>
      Effect.suspend(() => {
        const { onWrite } = elsewhere;
        if (functionId === stateSwap.id && isOfAccounts(payload)) {
          elsewhere.onWrite = undefined;
          onWrite?.();
        }
        return elsewhere.notesDown && isOfNotes(payload)
          ? Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId,
                message: "too late",
              })
            )
          : proceed;
      }),
    state
  );
  const live = serve(
    requestLive,
    // What connect tells an open page of an input.
    implement(inputChanged, ({ status }) =>
      Effect.sync(() => {
        told.push(status);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* registerServiceLive.handler(tasks).pipe(as("tasks"));
        yield* connect(provider, "main", tasks);
        return yield* effect;
      }).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { elsewhere, made, run, state, told };
};

export const main = { account: "main", service: "tasks" };
export const record = Effect.flatMap(storedAccount(main), Effect.fromOption);

export const ask = (
  whom: typeof BO | undefined,
  more: { readonly input?: string; readonly refused?: true } = {}
) =>
  askInputLive
    .handler({
      ...main,
      input: "password",
      ...(whom !== undefined && { for: whom }),
      ...more,
    })
    .pipe(as("tasks"));

/** The person gives it on the page, which showed whom it is for. */
export const give = (text: string, for_id?: string, input = "password") =>
  setInputLive.handler({
    ...main,
    input,
    text,
    ...(for_id !== undefined && { for_id }),
  });

/** A request that changes this user. */
export const send = (body: typeof request.input.Type.body, user = BO.id) =>
  call(request, {
    ...main,
    body,
    method: "POST",
    params: { user },
    path: PATH,
  });

/** What the account's row on the page is told. */
export const shown = listAccountsLive
  .handler({ service: "tasks" })
  .pipe(Effect.map(({ accounts: [row] }) => row?.inputs_ahead ?? []));

export const saidNo = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "";
export const posted = (before: number) =>
  provider.apiCalls.slice(before).filter((each) => each.startsWith("POST"));

/** The account as if this much of the hour were over. */
export const anHourLater = (made: ReturnType<typeof world>["made"]) =>
  Effect.sync(() => {
    made.changeAccount("tasks", "main", (stored) => ({
      ...stored,
      inputs_ahead: (stored.inputs_ahead ?? []).map((each) => ({
        ...each,
        until: new Date(0).toISOString(),
      })),
    }));
  });
