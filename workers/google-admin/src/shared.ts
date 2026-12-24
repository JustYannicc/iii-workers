// What every resource module shares: where the APIs live, the keys a caller may put into a path,
// page sizes, and one request through connect decoded with the function's schema.
import { Effect, Record, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";

export { reads, writes } from "google-suite";

export const DIRECTORY = "/admin/directory/v1";
// The Workspace of whoever signed in, so the caller never needs its customer id.
export const MY_CUSTOMER = "my_customer";
/** The Directory API's paths under one customer. */
export const CUSTOMER = `${DIRECTORY}/customer/${MY_CUSTOMER}`;
export const PAGE = 100;

export const { account, Failure } = service;

// Never only dots: "." and ".." would be read as part of the address.
const NOT_DOTS = /^(?!\.+$)/u;

/** A user or group as the Directory API names one: its id, or its email address. */
export const Key = Schema.String.check(
  Schema.isPattern(
    new RegExp(`${NOT_DOTS.source}[A-Za-z0-9._%+'-]+(?:@[A-Za-z0-9.-]+)?$`, "u")
  )
);

/** Anything else Google names in a path: an id, a domain, a feature's name. */
export const Segment = Schema.String.check(
  Schema.isPattern(new RegExp(`${NOT_DOTS.source}[^/]+$`, "u")),
  Schema.isMaxLength(256)
);

/** One path segment, escaped. */
export const at = (segment: string) => encodeURIComponent(segment);

export const Limit = (most: number, fallback = PAGE) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
    description: `Most to return, ${fallback} unless given (at most ${most}).`,
  });

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

/** Google's list answers name their next page this way. */
export const nextPageToken = Schema.optionalKey(Schema.String);

export const PageToken = Schema.optionalKey(Schema.String);

/**
 * An org unit's id, as org-units::get gives it (id:03ph8a2z1) or bare. The Reports API wants the
 * id: form, role assignments and Chrome printing the bare one; each function sends its own.
 */
export const OrgUnitId = Schema.String.check(
  Schema.isPattern(/^(?:id:)?[A-Za-z0-9_-]+$/u)
).annotate({
  description: "An org unit's id, such as id:03ph8a2z1 (the id: is optional).",
});
export const bareId = (id: string) => id.replace(/^id:/u, "");
export const prefixedId = (id: string) => `id:${bareId(id)}`;

/** A phone number in E.164 form, which nobody can take for an address. */
export const Phone = Schema.String.check(
  Schema.isPattern(/^\+[1-9]\d{6,14}$/u)
).annotate({ description: "In E.164 form, such as +15555550100." });

/** A text field Google may leave out. */
export const optional = Schema.optionalKey(Schema.String);

/** What a change that answers nothing returns. */
export const Done = Schema.Struct({ done: Schema.Literal(true) });

/** Free-form JSON Google describes per application, passed on as it came. */
export const { Json } = Schema;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Ask {
  readonly account?: string | undefined;
  readonly method?: Method;
  /** A path under the API, or a template of one with `params`: each value goes in params. */
  readonly path: string;
  readonly params?:
    | Readonly<Record<string, string | number | undefined>>
    | undefined;
  readonly query?: Readonly<
    Record<string, string | number | boolean | undefined>
  >;
  readonly body?: unknown;
}

/** Where a request goes: a path template, and the values connect fills it in with. */
export interface Where {
  readonly path: string;
  readonly params?:
    | Readonly<Record<string, string | number | undefined>>
    | undefined;
}

/** What lies below `above`: `rest` a template, its values in `params`. */
export const below = (
  above: Where,
  rest: string,
  params: NonNullable<Where["params"]> = {}
): Where => ({
  params: { ...above.params, ...params },
  path: `${above.path}${rest}`,
});

/** One request through connect, decoded with `schema`; a mismatch is `UnexpectedAnswer`. */
export const ask = <A>(request: Ask, schema: Schema.Codec<A, unknown>) =>
  service.send({ method: "GET", ...request }).pipe(service.as(schema));

/**
 * A Chrome printing collection (printers, printServers) and its parent, customers/{id}. Google
 * documents only the customer's own id there, so it is read first rather than trusting
 * my_customer.
 */
export const chrome = <A, E, R>(
  who: string | undefined,
  collection: "printers" | "printServers",
  use: (
    at_: Where & {
      readonly parent: string;
    }
  ) => Effect.Effect<A, E, R>
) =>
  ask(
    { account: who, path: `${DIRECTORY}/customers/${MY_CUSTOMER}` },
    Schema.Struct({ id: Schema.String })
  ).pipe(
    Effect.flatMap(({ id }) => {
      const parent = `customers/${at(id)}`;
      return use({
        params: { collection, customer: id },
        parent,
        path: `${DIRECTORY}/customers/{customer}/chrome/{collection}`,
      });
    })
  );

/** Google's update mask: the fields being changed, by name. */
export const maskOf = (changes: object) => Object.keys(changes).join(",");

/** One request whose answer is empty, as Google's deletes and actions are. POST unless given. */
export const act = (request: Ask) =>
  service
    .send({ method: "POST", ...request })
    .pipe(Effect.as({ done: true as const }));

/** How many came back, on the wide event: never who. */
export const counted = Effect.fn("google-admin.counted")(function* counted(
  count: number
) {
  const log = yield* EvlogLogger;
  log.set({ directory: { returned: count } });
});

/** A list answer under `key`, counted on the wide event, with the next page when it has one. */
export const listed = <K extends string, A>(
  key: K,
  items: readonly A[] | undefined,
  next?: string
) =>
  Effect.as(counted(items?.length ?? 0), {
    ...Record.singleton(key, items ?? []),
    next_page_token: next ?? null,
  });

/** A list answer that has no pages. */
export const all = <K extends string, A>(
  key: K,
  items: readonly A[] | undefined
) => Effect.as(counted(items?.length ?? 0), Record.singleton(key, items ?? []));

/** Most to return, for lists whose page size Google chooses unless told. */
export const Most = (most: number) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
    description: `Most to return (at most ${most}); Google's own page size unless given.`,
  });
