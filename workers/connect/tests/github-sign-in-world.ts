// Signing in to GitHub with gh, from the click on its row: against a program that behaves as gh does
// and a stand-in for GitHub's API.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { waitFor } from "iii-effect";
import { onTestFinished, vi } from "vitest";

import { accountAttemptLive, Attempts } from "../src/attempts.ts";
import { codeSignInLive } from "../src/code-sign-in.ts";
import { isOAuth } from "../src/contracts.ts";
import type { DeclaredEntry } from "../src/contracts.ts";
import { registerDeclared } from "../src/declared.ts";
import { readOf, under } from "./declared-review-world.ts";
import { startGitHub } from "./github-cli-stand-in.ts";
import { makeWorld, open } from "./harness.ts";
import type { Intercept, World, WorldOptions } from "./harness.ts";

export type InWorld = Layer.Success<World["layer"]>;

export const SCOPES = ["repo", "workflow", "admin:org", "notifications"];
/** A made-up token of the kind gh gets. */
export const madeUp = (word: string) => `gho_${word.repeat(6)}`;
export const FIRST = madeUp("first");
export const SECOND = madeUp("second");

export const entryAt = (origin: string, issuer = origin): DeclaredEntry => ({
  description: {
    api: { base_url: origin },
    auth: {
      authorization_endpoint: `${issuer}/login/oauth/authorize`,
      client: { type: "github_cli" },
      issuer,
      scopes: SCOPES,
      token_endpoint: `${issuer}/login/oauth/access_token`,
      type: "oauth2",
    },
    id: "github",
    identity: { id: "id", name: "login", path: "/user" },
    name: "GitHub",
  },
  owner: "github",
  store_as: { readers: ["github"], secret: "GH_TOKEN" },
});

/** GitHub in one suite as two services, each with scopes and a copy of its own. */
const scoped = (
  origin: string,
  id: string,
  scopes: readonly string[],
  secret: string
): DeclaredEntry => {
  const { description, owner } = entryAt(origin);
  assert.ok(isOAuth(description));
  return {
    description: {
      ...description,
      auth: { ...description.auth, scopes },
      id,
      name: id,
      suite: { id: "gh", name: "GitHub" },
    },
    owner,
    store_as: { readers: ["github"], secret },
  };
};

export const inOneSuite = (origin: string) => [
  scoped(origin, "github", ["repo"], "GH_TOKEN"),
  scoped(origin, "github-admin", ["admin:org"], "GH_ADMIN"),
];

interface Around {
  readonly connecting?: DeclaredEntry["description"]["connecting"];
  /** Declared in place of GitHub's one entry. */
  readonly entries?: (origin: string) => readonly DeclaredEntry[];
  readonly intercept?: Intercept;
}

export const world = async (
  options: WorldOptions = {},
  { connecting, entries, intercept }: Around = {}
) => {
  const github = await startGitHub();
  const lines: string[] = [];
  const made = makeWorld(
    {
      github_cli: github.gh,
      onEvent: (event) => {
        lines.push(JSON.stringify(event));
      },
      onLog: (level, message) => {
        lines.push(`${level} ${message}`);
      },
      ...options,
    },
    intercept
  );
  let opened = open(made);
  onTestFinished(async () => {
    await opened.close();
    await github.close();
  });
  const entry = entryAt(github.url);
  const declared = under(
    readOf(
      ...(entries?.(github.url) ?? [
        connecting === undefined
          ? entry
          : { ...entry, description: { ...entry.description, connecting } },
      ])
    )
  );
  let registered = false;
  const exit = async <A, E>(effect: Effect.Effect<A, E, InWorld>) => {
    if (!registered) {
      registered = true;
      assert.ok(Exit.isSuccess(await opened.run(declared(registerDeclared))));
    }
    return await opened.run(declared(effect));
  };
  const run = async <A, E>(effect: Effect.Effect<A, E, InWorld>) => {
    const ended = await exit(effect);
    assert.ok(Exit.isSuccess(ended), String(ended));
    return ended.value;
  };
  const ended = async (attempt: string) => {
    const end = await run(
      Effect.gen(function* endedAt() {
        const { read } = yield* Attempts;
        yield* waitFor(
          "the sign-in to end",
          read(attempt).pipe(Effect.map(({ state }) => state !== "waiting")),
          { within: "10 seconds" }
        );
        return yield* accountAttemptLive.handler({ attempt });
      })
    );
    return end.state;
  };
  const click = async (again?: { readonly account: string }) =>
    await run(
      codeSignInLive.handler(
        again === undefined
          ? { service: "github" }
          : { ...again, again: true, service: "github" }
      )
    );
  /** From the click to the connected account. */
  const connect = async (token = FIRST) => {
    const started = await click();
    await github.enter(token);
    assert.equal(await ended(started.attempt), "done");
    await github.next();
    return started;
  };
  /** Connect stops and starts again, with what it and its store kept. */
  const restart = async () => {
    await opened.close();
    opened = open(made);
    registered = false;
  };
  return { click, connect, ended, exit, github, lines, made, restart, run };
};

export const waitForRevoked = async (
  { revoked }: Awaited<ReturnType<typeof startGitHub>>,
  token: string
) => {
  await vi.waitFor(() => {
    assert.deepEqual(revoked, [{ signedIn: false, token }]);
  });
};

export const why = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a refusal");
  return String(exit);
};
