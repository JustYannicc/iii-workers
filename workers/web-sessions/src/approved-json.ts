// A json write a person approved: one of the site's own endpoints called with a body that holds,
// where the service worker says, exactly the facts the person approved. There is no page to read,
// so what is compared is what is sent: each bound place in the body must hold an approved
// argument, the terms (the total paid, to whom it goes, or what it publishes) must be among them,
// and web-sessions sends only the request the approval was built for.
import { Effect, Option, Schema } from "effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";

import {
  approvedFactsOf,
  carriesTheTerms,
  factsIn,
  freshNonce,
  issuedApproval,
  markOf,
} from "./approval.ts";
import { NotAllowed } from "./contracts.ts";
import type { Method, Step } from "./contracts.ts";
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

/** What a service worker's spend or send function knows when it builds a json write. */
export interface ApprovedJson extends ApprovedRequest {
  /**
   * What the body must hold, by JSON pointer (`/total/amount`, `/items/0/id`): facts the person
   * approved, rebuilt from the function's own arguments.
   */
  readonly binds: Readonly<Record<string, Schema.Json>>;
  /** Which bound places are the write's terms: their pointers, as a preview names its fields. */
  readonly terms: Pick<Preview, "total" | "recipient" | "published">;
  /** Who can see what a send publishes, when no bound place says so: an approved argument. */
  readonly audience?: string | undefined;
}

const JsonList = Schema.Array(Schema.Json);
const JsonRecord = Schema.Record(Schema.String, Schema.Json);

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

/**
 * The json write for `site.json`, or NotAllowed: when the proof was not issued here, the contract
 * is not a spend, send or physical act, a bound place holds something the person did not approve
 * or the body does not hold it, or the terms are not among the bound places.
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
        "a json write binds at least one place in its body to what the person approved"
      );
    }
    for (const [pointer, value] of bound) {
      if (factsIn(value).some((fact) => !approvedFacts.has(fact))) {
        return yield* refuse(
          `what ${pointer} must hold is not among the arguments the person approved`
        );
      }
      if (canonical(at(input.body, pointer)) !== canonical(value)) {
        return yield* refuse(
          `the body at ${pointer} does not hold what the person approved`
        );
      }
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
      { audience: input.audience, shows: { request: input.binds } },
      [terms],
      approvedFacts
    );
    const {
      audience: _audience,
      binds: _binds,
      terms: _terms,
      ...request
    } = input;
    const nonce = freshNonce();
    const intent: ApprovedJsonIntent = {
      [IssuedJson]: true,
      approved: requestDigestOf({ ...request, nonce, site }),
      nonce,
      request,
    };
    return intent;
  });
