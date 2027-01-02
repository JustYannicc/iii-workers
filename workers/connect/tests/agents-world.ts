// Google's app with a client for agents, a few services of Google's with tools and without, and a
// press of Connect as the page makes it: what the tests of the sign-in for agents run on.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { afterEach, onTestFinished } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { agentsSignInOf } from "../src/agents-account.ts";
import { NEVER_CHOSEN } from "../src/agents-way.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  addClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { standingForGoogle } from "./google-stand-in.ts";
import { makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

export const provider = await startProvider();
export const ADA = { email: "ada@example.com", id: "u-1" };
afterEach(() => {
  provider.onRefresh = undefined;
  provider.withhold = [];
  provider.person = ADA;
});
provider.person = ADA;

export const OWN = "google-agent-tools";
export const SUITE = "google-agents";
export const WHO = ["https://www.googleapis.com/auth/userinfo.email", "openid"];
const { origin } = new URL(provider.service.api.base_url);

/** Where a service's tools are, and what a sign-in for agents says it is for: that whole address. */
export const toolsAt = (id: string) => `${origin}/${id}/mcp`;
export const madeForTools = (...ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, toolsAt(id)]));

const member = (
  id: string,
  toolScopes: readonly string[] = [],
  suite = "google"
): OAuthService => {
  const { base_url } = provider.service.api;
  const tools = {
    names: ["list"],
    scopes: toolScopes,
    url: toolsAt(id),
  };
  return {
    ...provider.service,
    api: toolScopes.length === 0 ? { base_url } : { base_url, tools },
    auth: {
      ...provider.service.auth,
      authorization_params: {
        include_granted_scopes: "true",
        prompt: "select_account consent",
      },
      client: { type: "operator" },
      scopes: ["openid", `${id}.read`],
    },
    id,
    name: id,
    suite: { id: suite, name: suite },
  };
};
const ALL = [
  member("mail", ["mail.tools", "mail.tools.write"]),
  member("dates", ["dates.tools"]),
  // Google has no tools for it.
  member("forms"),
  member("projects", [], "google-cloud"),
];

type Env = Layer.Success<World["layer"]>;

export const asGoogle = standingForGoogle(
  provider,
  ALL.flatMap(({ api: { tools }, id }) =>
    tools?.scopes === undefined
      ? []
      : [{ scopes: tools.scopes, service: id, url: tools.url }]
  )
);

/** Runs with Google's app set up, its client for agents too unless told otherwise. */
export const inWorld = async <A, E>(
  what: Effect.Effect<A, E, Env>,
  {
    agents = true,
    made = makeWorld({ agent_sign_in: true }),
  }: { readonly agents?: boolean; readonly made?: World } = {}
) => {
  const { close, run } = open(made);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* ready() {
      for (const service of ALL) {
        yield* services.set(service.id, service);
      }
      const { client_ref: ref } = yield* addClientLive.handler({
        client_id: "the-app",
        name: "The app",
        secret: { pasted: "app-secret" },
        suite: "google",
      });
      if (agents) {
        yield* updateClientLive.handler({
          agents: {
            client_id: "agents-app",
            secret: { pasted: "agents-secret" },
          },
          client_ref: ref,
          suite: "google",
        });
      }
      return yield* what;
    }).pipe(asGoogle)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const asked = (url: string) => {
  const params = new URL(url).searchParams;
  return {
    app: params.get("client_id"),
    before: params.get("include_granted_scopes"),
    hint: params.get("login_hint"),
    scopes: params.get("scope")?.split(" ").toSorted(),
  };
};

type Input = Parameters<typeof signInTabLive.handler>[0];

/** Presses once and consents on every page; `between` runs before each page after the first. */
export const press = <E = never>(
  input: Input,
  between: Effect.Effect<unknown, E, Env> = Effect.void
) =>
  Effect.gen(function* pressed() {
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
    });
    assert.ok("url" in started);
    const signIns = yield* SignIns;
    const pages = [asked(started.url)];
    let done = yield* signIns.finish(provider.consent(started.url));
    while (done.next !== undefined) {
      yield* between;
      pages.push(asked(done.next.url));
      done = yield* signIns.finish(provider.consent(done.next.url));
    }
    return { done, pages, review };
  });

export const both = press({
  service: "mail",
  services: ["mail", "forms", OWN],
});
/** A choice of the tools as it is stored for an account, for a test that stores it at a moment of its own. */
export const toolsChosenFor = (record: AccountRecord) => ({
  ...NEVER_CHOSEN,
  account_id: record.account_id,
  agents_use: "tools",
  chosen_at: "2026-12-29T12:00:00.000Z",
  connected_at: record.connected_at,
  identity: { id: record.identity.id, name: record.identity.name },
  suite: record.service,
});
export const agentsOf = Effect.gen(function* agentsNow() {
  return yield* agentsSignInOf(yield* findAccount("google", "main"));
});
export const appsAsked = ({
  pages,
}: {
  readonly pages: readonly ReturnType<typeof asked>[];
}) => pages.map(({ app }) => app);

/** What the person leaves unticked on Google's page from now on, until the test is over. */
export const withholds = (...scopes: string[]) => {
  provider.withhold = scopes;
};

/** Another person is signed in at Google in the browser from now on, until the test is over. */
export const someoneElse = () => {
  provider.person = { email: "eve@example.com", id: "u-9" };
};

/** Run while the local provider is renewing a sign-in. */
export const onNextRefresh = (run: () => void) => {
  provider.onRefresh = () => {
    provider.onRefresh = undefined;
    run();
  };
};
