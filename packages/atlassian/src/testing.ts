import {
  AccountNotFound,
  getAccount,
  listAccounts,
  request,
} from "connect/contracts";
import type { defineService } from "connect/service";
import { asSent } from "connect/testing";
// Testing a product's worker without an engine, connect or Atlassian (`atlassian/testing`): its
// functions on a test worker, with stand-ins for connect::request (answered by the product's
// fake, its withheld fields replaced as connect replaces them) and connect::accounts::list and ::get that
// keep accounts under the suite as connect does, for the public tenant_info, and every wide event
// collected.
import { Effect, Layer, Option } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { makeSiteLookup, SiteLookup, TenantLookup } from "./sites.ts";
import type { Answer, Request } from "./stand-in.ts";
import type { Product } from "./suite.ts";
import { TOKEN_SERVICE } from "./suite.ts";
import { tokenAccounts } from "./token.ts";
import { withheldAt } from "./withheld.ts";

export { unshownFields } from "./fields-shown.ts";
export type { Example } from "./fields-shown.ts";

/** As connect does: every withheld field is replaced in the answer, at any depth. */
const withheld = (body: unknown, fields: readonly string[]): unknown => {
  if (fields.length === 0 || typeof body !== "object" || body === null) {
    return body;
  }
  if (Array.isArray(body)) {
    return body.map((item: unknown) => withheld(item, fields));
  }
  return Object.fromEntries(
    Object.entries(body).map(([key, value]: [string, unknown]) => [
      key,
      fields.includes(key) ? "[withheld]" : withheld(value, fields),
    ])
  );
};

/** One request a function asked connect to send. */
export type Sent = typeof request.input.Type;

/** A path at the site's own address as the fake knows it, under the product's prefix. */
const underProduct = (path: string, product: Product, cloudId: string) =>
  `/ex/${product}/${cloudId}${path.replace(/^\/gateway\/api(?=\/jsm\/assets\/)/u, "")}`;

/**
 * Serve `functions` (their settings provided) for the product of `service`, with connect's
 * requests answered by `fake`. `sites` maps a site's host to its cloud id, for API token
 * accounts. One account, `work`, is connected and is the default unless `noDefault`; with
 * `token`, it is an API token for the first of `sites`, whose requests `sent` holds as they go to
 * that site and the fake answers as the product's. `none` leaves nothing connected.
 */
export const productTestWorker = (options: {
  readonly functions: Layer.Layer<
    never,
    never,
    IIIWorker | SiteLookup | TenantLookup
  >;
  readonly service: ReturnType<typeof defineService>;
  readonly product: Product;
  readonly fake: (request: Request) => Answer;
  readonly sites: Readonly<Record<string, string>>;
  readonly token?: boolean;
  readonly noDefault?: boolean;
  readonly none?: boolean;
  /** The scopes that mark a site as the product's, as the worker passes to `sitesLayer`. */
  readonly identifying?: readonly string[];
  /** Who calls: `{ worker: "harness" }` for calls an agent makes and a person approves. */
  readonly caller?: { readonly worker: string };
  /** What the account was granted, as connect lists it; nothing said unless given. */
  readonly scopes?: readonly string[];
}) => {
  const sent: Sent[] = [];
  const readingPosts: string[] = [];
  const events: WideEvent[] = [];
  const looked: string[] = [];
  // Whether connect::accounts::list answers; a test turns it off.
  const connectAnswers = { down: false };
  const isDefault = options.noDefault !== true;
  const isToken = options.token === true;
  const [[tokenHost, cloudId] = ["", ""]] = Object.entries(options.sites);
  // Which of the two suites the account is in; asked by a suite's or a service's id.
  const isHere = (service: string) =>
    options.none !== true && isToken === (service === TOKEN_SERVICE);
  // As connect: a name it does not know, or no name and no default, is AccountNotFound.
  const accountFor = (asked: {
    readonly account?: string | undefined;
    readonly service: string;
  }): Effect.Effect<string, AccountNotFound> => {
    const account = asked.account ?? (isDefault ? "work" : undefined);
    return account === "work" && isHere(asked.service)
      ? Effect.succeed(account)
      : Effect.fail(
          new AccountNotFound({
            available: isHere(asked.service) ? ["work"] : [],
            service: asked.service,
            sign_in_url: `https://engine.example.com/connect/start?service=${asked.service}`,
            ...(asked.account === undefined ? {} : { account: asked.account }),
          })
        );
  };
  const accountRow = (name: string) => ({
    account: name,
    connected_at: "2026-12-08T10:00:00.000Z",
    default: isDefault,
    identity: { id: "u-1", name: "ada@example.com" },
    labels: [],
    scopes: [...(options.scopes ?? [])],
    service: isToken ? TOKEN_SERVICE : "atlassian",
    services: [isToken ? TOKEN_SERVICE : options.service.id],
    sign_in_url: `https://engine.example.com/connect/start?service=${options.service.id}&account=${name}`,
    status: "connected" as const,
    ...(isToken
      ? {
          secret: "secret://ATLASSIAN_TOKEN",
          site: tokenHost.split(".")[0] ?? "",
        }
      : {}),
  });
  const connect = serve(
    implement(getAccount, (input) =>
      connectAnswers.down
        ? Effect.die("connect is away")
        : accountFor(input).pipe(
            Effect.map((account) => ({
              ...accountRow(account),
              account_id: "00000000-0000-4000-8000-000000000001",
              display_name: "ada@example.com",
              named: false,
            }))
          )
    ),
    implement(request, (asked) =>
      Effect.gen(function* answerRequest() {
        // As connect sends it: a templated path filled in from its params.
        const input = asSent(asked);
        sent.push(input);
        if (asked.method === "POST" && asked.reads === true) {
          readingPosts.push(input.path);
        }
        const account = yield* accountFor(input);
        const answer = options.fake(
          isToken
            ? {
                ...input,
                path: underProduct(input.path, options.product, cloudId),
              }
            : input
        );
        const { api } = isToken
          ? tokenAccounts.service
          : options.service.service;
        const fields = withheldAt(api.withhold, input.path);
        return {
          account,
          ...answer,
          body: withheld(answer.body, fields),
          // No fake redirects, and connect says so to a caller that asked.
          ...(input.redirects !== undefined && { redirect: null }),
        };
      })
    ),
    // Connect keeps accounts under the suite and lists them by it.
    implement(listAccounts, (input) =>
      connectAnswers.down
        ? Effect.die("connect is away")
        : Effect.succeed({
            accounts: (input.service === undefined || isHere(input.service)
              ? ["work"]
              : []
            ).map(accountRow),
          })
    )
  );
  // One lookup across the test's calls, as one worker keeps it across invocations.
  const sites = Layer.mergeAll(
    Layer.succeed(
      SiteLookup,
      Effect.runSync(
        makeSiteLookup(options.service, options.product, options.identifying)
      )
    ),
    Layer.succeed(TenantLookup, {
      cloudId: (host) =>
        Effect.sync(() => {
          looked.push(host);
          return Option.fromNullishOr(options.sites[host]);
        }),
    })
  );
  const layer = Layer.mergeAll(
    options.functions.pipe(Layer.provide(sites)),
    connect
  ).pipe(
    Layer.provideMerge(
      testLayer({
        ...(options.caller && { caller: options.caller }),
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  /** Run an effect, usually a `call` of one of the functions, and get its result. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
  return {
    connectAnswers,
    events,
    looked,
    /** The paths of the POSTs that told connect that they only read, in order. */
    readingPosts,
    run,
    sent,
  };
};
