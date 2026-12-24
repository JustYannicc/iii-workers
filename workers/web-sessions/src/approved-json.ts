// A json write a person approved: one of the site's own endpoints called with a body that holds,
// where the service worker says, exactly the facts the person approved. There is no page to read,
// so what is compared is what is sent: each bound place in the body must hold an approved
// argument, the terms (the total paid, to whom it goes, what it publishes or what it deletes) must
// be among them, and web-sessions sends only the request the approval was built for.
import { fillPath } from "connect/path-template";
import { Effect, Option, Schema } from "effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";

import {
  approvedFactsOf,
  argumentsOf,
  carriesTheTerms,
  factsIn,
  freshNonce,
  issuedApproval,
  markOf,
} from "./approval.ts";
import { NotAllowed } from "./contracts.ts";
import type { Method, Step } from "./contracts.ts";
import { JsonList, JsonRecord, keysIn, unapprovedPlaces } from "./deletion.ts";
import { canonical, requestDigestOf } from "./preview.ts";

/** Set only on a json write this module built: the kit's `json` takes no approval without it. */
export const IssuedJson: unique symbol = Symbol("web-sessions approved json");

/** The request a json write sends, as the person approved it. */
export interface ApprovedRequest {
  readonly account: string;
  readonly method: Exclude<typeof Method.Type, "GET">;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Schema.Json;
  readonly origin?: string;
}

/** A json write that carries an approval: only `approvedJson` makes one. */
export interface ApprovedJsonIntent {
  readonly [IssuedJson]: true;
  readonly approved: string;
  /** Spent by web-sessions as it sends: the write is sent once. */
  readonly nonce: string;
  readonly request: ApprovedRequest;
}

type Preview = Extract<Step, { readonly do: "preview" }>;

/** What a service worker's function that asks the person knows when it builds a json write. */
export interface ApprovedJson extends ApprovedRequest {
  /**
   * The values of the path's placeholders (`/lessons/{lesson}/enrollment`), filled in as
   * `connect::request` fills a template: `{name}` one encoded segment, `{name*}` several, `{+name}`
   * a path given whole after a fixed prefix. Every placeholder needs one and every one fills one.
   */
  readonly params?: Readonly<Record<string, string>>;
  /**
   * What the request must hold, by where: a JSON pointer into the body (`/total/amount`), a path
   * placeholder (`{lesson}`), or a query value (`?date`). Facts the person approved, rebuilt from
   * the function's own arguments (a number among them counts in its decimal form).
   */
  readonly binds: Readonly<Record<string, Schema.Json>>;
  /** Which bound places are the write's terms: their pointers, as a preview names its fields. */
  readonly terms: Pick<
    Preview,
    "total" | "recipient" | "published" | "removed"
  >;
  /** Who can see what a send publishes, when no bound place says so: an approved argument. */
  readonly audience?: string | undefined;
  /**
   * What a deletion for good takes, as the person knows it (its name, its date), when the request
   * holds only its id: an approved argument. Nothing sent can be compared with it, so the function
   * reads the name from the service before it deletes.
   */
  readonly named?: string | undefined;
  /**
   * The places of a deletion for good, as `binds` names them, whose value is the worker's own and
   * the same in every call (`/confirm`). Any other place that is not bound is refused. Nothing
   * checks that the value never changes: that is the author's word, so never name a place here whose
   * value comes from a caller or from the service.
   */
  readonly fixed?: readonly string[] | undefined;
}

/** One step down a JSON value, or undefined where there is none. */
const child = (
  here: Schema.Json | undefined,
  key: string
): Schema.Json | undefined => {
  const list = Schema.decodeUnknownOption(JsonList)(here);
  if (Option.isSome(list)) {
    return /^(?:0|[1-9]\d*)$/u.test(key) ? list.value[Number(key)] : undefined;
  }
  const record = Schema.decodeUnknownOption(JsonRecord)(here);
  return Option.isSome(record) && Object.hasOwn(record.value, key)
    ? record.value[key]
    : undefined;
};

/** The value at a JSON pointer (RFC 6901), or undefined where there is none. */
const at = (
  value: Schema.Json | undefined,
  pointer: string
): Schema.Json | undefined => {
  if (pointer === "") {
    return value;
  }
  if (!pointer.startsWith("/")) {
    return undefined;
  }
  let here = value;
  for (const raw of pointer.slice(1).split("/")) {
    here = child(here, raw.replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  return here;
};

/** What the request holds at a bind's place: the body by pointer, a path value, a query value. */
const heldAt = (input: ApprovedJson, key: string): Schema.Json | undefined => {
  const param = /^\{(?<name>[^{}]+)\}$/u.exec(key)?.groups?.name;
  if (param !== undefined) {
    return input.params?.[param];
  }
  if (key.startsWith("?")) {
    return input.query?.[key.slice(1)];
  }
  return at(input.body, key);
};

/**
 * The json write for `site.json`, or NotAllowed: when the proof was not issued here, the contract
 * is not a spend, send, physical act or deletion for good, a bound place holds something the person
 * did not approve or the body does not hold it, the terms are not among the bound places, or a
 * deletion for good writes a query into its path or sends something that is neither bound nor
 * `fixed`.
 */
export const approvedJsonOf = (
  site: string,
  proof: PersonApproved<ApprovalSpec>,
  input: ApprovedJson
) =>
  Effect.gen(function* approveJson() {
    const approval = yield* issuedApproval(site, proof);
    const onBehalf = yield* markOf(site, approval);
    const approvedFacts = approvedFactsOf(approval);
    const refuse = (reason: string) => new NotAllowed({ reason, site });
    const bound = Object.entries(input.binds);
    if (bound.length === 0) {
      return yield* refuse(
        "a json write binds at least one place in its body, path or query to what the person approved"
      );
    }
    const deletes = onBehalf === "deletes_for_good";
    const approvedKeys = new Set([
      ...approvedFacts,
      ...keysIn(argumentsOf(approval)),
    ]);
    // A query written into the path is no place, so nothing would hold it to the approval.
    if (deletes && input.path.includes("?")) {
      return yield* refuse(
        "a deletion for good writes no query into its path: give it in query, where it is bound or named in fixed"
      );
    }
    // Filled as connect::request fills a template: {name}, {name*}, {+name}.
    const filled = fillPath(input.path, input.params ?? {});
    if (!filled.ok) {
      return yield* refuse(filled.reason);
    }
    for (const [pointer, value] of bound) {
      if (
        factsIn(value).some((fact) => !approvedFacts.has(fact)) ||
        (deletes && keysIn(value).some((key) => !approvedKeys.has(key)))
      ) {
        return yield* refuse(
          `what ${pointer} must hold is not among the arguments the person approved`
        );
      }
      if (canonical(heldAt(input, pointer)) !== canonical(value)) {
        return yield* refuse(
          `the request at ${pointer} does not hold what the person approved`
        );
      }
    }
    const unapproved = deletes ? unapprovedPlaces(input) : [];
    if (unapproved.length > 0) {
      return yield* refuse(
        `a deletion for good sends only what the person approved: bind ${unapproved.join(", ")}, or name it in fixed when it is the same in every call`
      );
    }
    // The terms named as a preview names them, over the bound places.
    const terms: Preview = {
      as: "request",
      do: "preview",
      fields: Object.fromEntries(
        bound.map(([pointer]) => [pointer, { css: pointer }])
      ),
      ...input.terms,
    };
    yield* carriesTheTerms(
      site,
      onBehalf,
      {
        audience: input.audience,
        named: input.named,
        shows: { request: input.binds },
      },
      [terms],
      approvedFacts
    );
    const {
      audience: _audience,
      binds: _binds,
      fixed: _fixed,
      named: _named,
      params: _params,
      terms: _terms,
      ...rest
    } = input;
    // What is sent, and what the digest covers, is the path filled in.
    const request: ApprovedRequest = { ...rest, path: filled.path };
    const nonce = freshNonce();
    const intent: ApprovedJsonIntent = {
      [IssuedJson]: true,
      approved: requestDigestOf({ ...request, nonce, site }),
      nonce,
      request,
    };
    return intent;
  });
