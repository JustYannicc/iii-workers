// What a sign-in for agents asks for and whose it will be, worked out as it starts: the account of
// the same app under the same name, its services whose own tools say what they need, and the client
// for agents of the very app that account signed in with.
import { Effect } from "effect";

import { accountsOf, onOf, services, signedInAt } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsSignInOf } from "./agents-account.ts";
import { appSuite, isForAgents } from "./apart.ts";
import type { OAuthService, Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { boundClient, clientsOf } from "./oauth-clients.ts";
import { agentsOn, coveredServices } from "./own-services.ts";
import { say, suiteNameOf } from "./said.ts";

/** The services a sign-in for agents asks for, by id: where their tools are, and what they need. */
export type ToolsAsked = Readonly<
  Record<string, { readonly scopes: readonly string[]; readonly url: string }>
>;

const toolsOf = (covered: readonly OAuthService[]): ToolsAsked =>
  Object.fromEntries(
    covered.flatMap(({ api: { tools }, id }) =>
      tools?.scopes === undefined
        ? []
        : [[id, { scopes: tools.scopes, url: tools.url }]]
    )
  );

/** Of what was asked for, what was granted whole: each service with the address of its tools. */
export const coveredBy = (
  asked: ToolsAsked,
  granted: readonly string[]
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(asked).flatMap(([id, { scopes, url }]) =>
      scopes.every((scope) => granted.includes(scope)) ? [[id, url]] : []
    )
  );

/** The plan of a sign-in for agents under an account's name, or why there is nothing to start. */
export const agentsPlan = Effect.fnUntraced(function* agentsPlan(
  service: OAuthService,
  suite: string,
  account: string
) {
  if (!(yield* agentsOn)) {
    return yield* signInFailed("not_set_up", say("sign-in.agents-off"));
  }
  const app = appSuite(suite);
  const ordinary = (yield* accountsOf(app)).find(
    (record) => record.account === account
  );
  if (ordinary === undefined) {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.agents-alone", { suite: suiteNameOf({ id: app }) })
    );
  }
  const on = onOf(ordinary);
  const covered = (yield* coveredServices(yield* services.list, app)).filter(
    ({ id }) => Object.hasOwn(on, id)
  );
  if (covered.length === 0) {
    return yield* signInFailed("not_set_up", say("sign-in.agents-nothing"));
  }
  // Another app's client for agents would be another project's, with a page of its own.
  const bound = boundClient(
    yield* clientsOf(app),
    ordinary,
    signedInAt(service)
  );
  if (bound._tag !== "client") {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.bound-client-gone", { suite: suiteNameOf({ id: app }) })
    );
  }
  const tools = toolsOf(covered);
  const more = Object.values(tools).flatMap(({ scopes }) => scopes);
  return {
    clientRef: bound.client.client_ref,
    ordinary,
    service: {
      ...service,
      auth: { ...service.auth, more_scopes: [...new Set(more)].toSorted() },
    },
    tools,
  };
});

/**
 * Whether a press for an account also asks for agents, though nobody ticked it: its sign-in for
 * agents ended and this signs the account in again, or it turns on a service with tools that
 * sign-in was not made for.
 */
export const agentsAskedToo = Effect.fnUntraced(function* agentsAskedToo(
  existing: AccountRecord | undefined,
  asked: readonly Service[],
  renew: boolean
) {
  const agents =
    existing === undefined ? undefined : yield* agentsSignInOf(existing);
  if (agents === undefined || Object.keys(onOf(agents)).length === 0) {
    return false;
  }
  if (renew) {
    return agents.status === "needs_sign_in";
  }
  const made = agents.tools_for ?? {};
  return (yield* coveredServices(asked, appSuite(agents.service))).some(
    ({ id }) => !Object.hasOwn(made, id)
  );
});

/** The sign-ins of one press after its first, the one for agents last: it covers what the rest turn on. */
export const agentsLast = (groups: readonly (readonly OAuthService[])[]) =>
  groups.toSorted(
    ([a], [b]) =>
      Number(isForAgents(a?.suite?.id ?? "")) -
      Number(isForAgents(b?.suite?.id ?? ""))
  );
