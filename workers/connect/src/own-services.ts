// Connect's own services: what an account is signed in for that no worker describes, since it covers
// several of theirs. Today that is one, the sign-in agents use a provider's own tools with: its suite
// is kept apart (apart.ts), and connect derives it from the services whose tools it covers. Nobody
// can register one, and only connect's page and connect itself are told of one: to every other
// caller its id is unknown.
import { Context, Effect, Option } from "effect";

import { isForAgents, OWN } from "./apart.ts";
import { isOAuth } from "./contracts.ts";
import type { OAuthService, Service } from "./contracts.ts";
import { Operator } from "./operator.ts";
import { whyNotTools } from "./tool-rules.ts";

/** Whether connect's page asks, or connect itself: only then are its own services there. */
export const SeesOwn = Context.Reference<boolean>("connect/SeesOwn", {
  defaultValue: () => false,
});

/** Runs something as connect itself, which knows its own services. */
export const seeingOwn = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, SeesOwn, true);

const OWN_IDS: ReadonlySet<string> = new Set(OWN.map(({ id }) => id));

/** Whether an id is that of a service of connect's own. */
export const isOwnId = (id: string): boolean => OWN_IDS.has(id);

const suiteIdOf = ({ id, suite }: Pick<Service, "id" | "suite">) =>
  suite?.id ?? id;

/**
 * Whether a description takes the id or the suite of a service of connect's own, or the suite's name
 * as its id: one id means either to whoever names it.
 */
export const takesOwn = (service: Pick<Service, "id" | "suite">): boolean =>
  isOwnId(service.id) ||
  isForAgents(service.id) ||
  isForAgents(suiteIdOf(service));

/** How a provider signs people in, and where it says who did. */
interface Provider {
  readonly identity: NonNullable<Service["identity"]>;
  readonly signsIn: Pick<
    OAuthService["auth"],
    | "authorization_endpoint"
    | "authorization_params"
    | "issuer"
    | "token_endpoint"
  >;
  readonly tools: (typeof OWN)[number]["tools"];
}

/**
 * For a test alone: a stand-in in the provider's place. Everywhere else it is null, and each own
 * service signs in as written for it (apart.ts).
 */
export const OwnProvider = Context.Reference<Provider | null>(
  "connect/OwnProvider",
  { defaultValue: () => null }
);

/** Whether a service's tools are a product's of the table, asking for nothing the table does not. */
const isListed = (
  { api: { tools }, id }: Service,
  { tools: table }: Pick<Provider, "tools">
) =>
  tools?.scopes !== undefined &&
  table.some(
    ({ scopes, service, url }) =>
      service === id &&
      url === tools.url &&
      tools.scopes?.every((scope) => scopes.includes(scope)) === true
  );

/** Whether a service signs in where a provider does: one that says otherwise is not the provider's. */
const signsInThere = (
  { auth }: OAuthService,
  { signsIn }: Pick<Provider, "signsIn">
) =>
  auth.issuer === signsIn.issuer &&
  auth.token_endpoint === signsIn.token_endpoint &&
  auth.authorization_endpoint === signsIn.authorization_endpoint;

const coveredIn = (
  all: readonly Service[],
  app: string,
  provider: Pick<Provider, "signsIn" | "tools">
): readonly OAuthService[] =>
  all
    .filter(isOAuth)
    .filter(
      (service) =>
        suiteIdOf(service) === app &&
        whyNotTools(service) === undefined &&
        signsInThere(service, provider) &&
        isListed(service, provider)
    )
    .toSorted((a, b) => a.id.localeCompare(b.id));

/**
 * The services of a suite whose tools its sign-in for agents covers, by id: the one answer to that
 * for what is offered, what is asked for and what a token is handed out for.
 */
export const coveredServices = Effect.fnUntraced(function* coveredServices(
  all: readonly Service[],
  app: string
) {
  const own = OWN.find((each) => each.with === app);
  return own === undefined
    ? []
    : coveredIn(all, app, (yield* OwnProvider) ?? own);
});

/**
 * The one worker a description may come from, if its tools are a product's a sign-in for agents
 * covers and it says what they need: one sign-in serves every product, so none but the product's own
 * worker is ever let into it. Any other leaves the permissions out, and is never covered.
 */
export const toolsWorkerOf = Effect.fnUntraced(function* toolsWorkerOf({
  api: { tools },
}: Service) {
  if (tools?.scopes === undefined) {
    return;
  }
  const standIn = yield* OwnProvider;
  const table = standIn?.tools ?? OWN.flatMap((own) => own.tools);
  return table.find(({ url }) => url === tools.url)?.service;
});

/** Every service any sign-in for agents covers. */
export const coveredAnywhere = Effect.fnUntraced(function* coveredAnywhere(
  all: readonly Service[]
) {
  const found: OAuthService[] = [];
  for (const { with: app } of OWN) {
    found.push(...(yield* coveredServices(all, app)));
  }
  return found;
});

/**
 * Connect's own services beside the ones registered: each only while a service it covers is. Of
 * those only the permissions their tools need are taken over, and a sign-in asks for no others than
 * those of the services that are on (agents-plan.ts).
 */
const ownBeside = (
  all: readonly Service[],
  standIn: Provider | null
): readonly OAuthService[] =>
  OWN.flatMap(
    ({
      identity,
      identityScopes,
      signsIn,
      suite,
      tools,
      with: app,
      ...said
    }) => {
      const provider: Provider = standIn ?? { identity, signsIn, tools };
      const covered = coveredIn(all, app, provider);
      return covered.length === 0
        ? []
        : [
            {
              ...said,
              // Its token goes to the tools of what it covers, never to an address of its own.
              api: { base_url: provider.signsIn.issuer },
              auth: {
                ...provider.signsIn,
                client: { type: "operator" as const },
                // None of these is needed for the grant itself to count (sign-in.ts).
                more_scopes: [
                  ...new Set(
                    covered.flatMap(({ api }) => api.tools?.scopes ?? [])
                  ),
                ].toSorted(),
                scopes: identityScopes,
                type: "oauth2" as const,
              },
              identity: provider.identity,
              suite,
            },
          ];
    }
  );

/** Whether whoever runs the engine switched the sign-in for agents on. */
export const agentsOn = Effect.serviceOption(Operator).pipe(
  Effect.map(
    (operator) => Option.isSome(operator) && operator.value.agentSignIn
  )
);

/** The services registered, and connect's own where whoever runs the engine switched them on. */
export const withOwn = Effect.fnUntraced(function* withOwn(
  stored: readonly Service[]
) {
  // One stored under such a name from before it was connect's is nobody's.
  const registered = stored.filter((service) => !takesOwn(service));
  return (yield* agentsOn)
    ? [...registered, ...ownBeside(registered, yield* OwnProvider)]
    : registered;
});
