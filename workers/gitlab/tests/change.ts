// One change that asks the person first, as the tests put it through its paces. The table in
// changes.ts holds one per function.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Answer, Refusal, Sent } from "connect/testing";
import { Predicate, Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise } from "person-approval/testing";

import {
  allowShownWhole,
  fromSession,
  gate,
  gitlab,
  ok,
  SESSION,
  signingGate,
} from "./fixtures.ts";

/** What a run came to: why it failed, if it did, and where its requests went. */
interface Ran {
  readonly bodies: readonly unknown[];
  readonly failure: string;
  readonly paths: readonly string[];
}

export interface Change {
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
  readonly expected: {
    /** The bodies of the requests that change something. */
    readonly bodies: readonly unknown[];
    /** What the person approving it reads. */
    readonly line: string;
    readonly paths: readonly string[];
  };
  readonly id: string;
  /** Approved, then made once more. */
  readonly approved: () => Promise<Ran>;
  readonly denied: () => Promise<Ran>;
  /** Approved, while GitLab has something else than the person read; undefined when nothing is checked. */
  readonly elsewhere: (() => Promise<Ran>) | undefined;
  readonly line: () => Promise<string>;
  /** The line with this in place of every text that may be shortened. */
  readonly longest: (text: string) => Promise<string>;
  /** Approved, and the change itself refused with words of GitLab's own. */
  readonly refused: () => Promise<Refusal | undefined>;
  /** Approved, each read by itself sent on to there: those after which the change was made all the same. */
  readonly sentOn: (to: string) => Promise<readonly string[]>;
  /** Approved, and the change itself sent on to there: how it failed, and how each write was sent. */
  readonly writtenOn: (to: string) => Promise<{
    /** The failure in words, or the answer of a change that looks at what GitLab has by itself. */
    readonly message: string;
    readonly hasFailed: boolean;
    readonly writes: readonly Sent[];
  }>;
  /** Made by another worker, outside any session. */
  readonly unasked: () => Promise<Ran>;
}

const reads = ({ method }: Sent) => method === "GET";

const isTagged = Schema.is(Schema.Struct({ _tag: Schema.String }));
const isReasoned = Schema.is(
  Schema.Struct({
    _tag: Schema.Literals(["NeedsPersonApproval", "NotWhatWasApproved"]),
    reason: Schema.String,
  })
);

/** Why a call the person did not approve, or read otherwise, did not run; else the failure's name. */
const nameOf = (failure: { readonly _tag: string }) =>
  isReasoned(failure) ? failure.reason : failure._tag;

/** The texts a line may shorten, and a list of names of which only what is given is longer. */
const TEXTS = new Set([
  "body",
  "comment",
  "description",
  "merge_commit_message",
  "message",
  "name",
  "thread_starts_with",
  "title",
  "title_now",
  "value",
  "was",
]);

/** What the line a person reads for `input` says. */
export const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const result = await gitlab(ok({})).run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};

export const change = <I extends object, O, E>(spec: {
  /** What GitLab has at the paths it reads once something was changed, where that matters. */
  readonly after?: (sent: Sent) => Answer;
  /** What GitLab answers the change with. */
  readonly answers: unknown;
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >;
  readonly expected: Change["expected"];
  /** What GitLab has at the paths it reads first. */
  readonly has?: (sent: Sent) => Answer;
  readonly input: I;
  /** The same, holding something else than the person read. */
  readonly other?: (sent: Sent) => Answer;
  /** Whether its `name` is a branch or a key, which a line never shortens. */
  readonly keepsName?: boolean;
  /** Whether the person has to be shown the whole call, since its line can leave names out. */
  readonly needsWhole?: boolean;
}): Change => {
  const { answers, contract, describe, expected, input, other } = spec;
  const has = spec.has ?? (() => ok({}));
  const allow = () => {
    gate.clear();
    if (spec.needsWhole === true) {
      allowShownWhole(contract, input);
    } else {
      gate.allow(contract, input, SESSION);
    }
  };
  const failing = async (
    worker: ReturnType<typeof gitlab>,
    options: Parameters<typeof call>[2] = fromSession
  ): Promise<Ran & { readonly cause: { readonly _tag: string } }> => {
    const result = await worker.run(call(contract, input, options));
    assert.ok(result._tag === "Failure", `${contract.id} went through`);
    assert.ok(isTagged(result.failure));
    return {
      bodies: worker.sent.filter((one) => !reads(one)).map(({ body }) => body),
      cause: result.failure,
      failure: nameOf(result.failure),
      paths: worker.sent.map(wentTo),
    };
  };
  const worker = (at: (sent: Sent) => Answer = has) => {
    let isChanged = false;
    return gitlab((sent) => {
      if (reads(sent)) {
        return (isChanged ? (spec.after ?? at) : at)(sent);
      }
      isChanged = true;
      return ok(answers);
    });
  };
  return {
    approved: async () => {
      allow();
      const running = worker();
      const result = await running.run(call(contract, input, fromSession));
      assert.ok(
        result._tag === "Success",
        `${contract.id}: ${JSON.stringify(result)}`
      );
      return await failing(running);
    },
    denied: async () => {
      gate.clear();
      if (spec.needsWhole === true) {
        signingGate();
      }
      gate.decide("person_denies", SESSION, contract.id, input);
      return await failing(worker());
    },
    elsewhere:
      other === undefined
        ? undefined
        : async () => {
            allow();
            return await failing(worker(other));
          },
    expected,
    id: contract.id,
    toldOtherwise: async () =>
      await toldOtherwise({ calls: [input], contract, describe }),
    line: async () => await lineOf(describe, input),
    longest: async (text) => {
      const longer = Object.fromEntries(
        Object.entries(input).map(([key, value]) => [
          key,
          TEXTS.has(key) &&
          Predicate.isString(value) &&
          !(key === "name" && spec.keepsName === true)
            ? text
            : value,
        ])
      );
      return await lineOf(describe, {
        ...input,
        ...longer,
        account: "a".repeat(16),
      });
    },
    refused: async () => {
      allow();
      const refusing = gitlab((sent) =>
        reads(sent)
          ? has(sent)
          : { body: { message: "words of the service" }, status: 403 }
      );
      const { cause } = await failing(refusing);
      assert.ok(!JSON.stringify(cause).includes("words of the service"));
      return refusedWith(cause);
    },
    sentOn: async (to) => {
      allow();
      const asked = worker();
      await asked.run(call(contract, input, fromSession));
      const looks = asked.sent.filter(reads).map(wentTo);
      const went: string[] = [];
      for (const look of new Set(looks)) {
        allow();
        const redirecting = gitlab((sent) => {
          if (!reads(sent)) {
            return ok(answers);
          }
          return wentTo(sent) === look
            ? { body: null, headers: { location: to }, status: 302 }
            : has(sent);
        });
        // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
        await redirecting.run(call(contract, input, fromSession));
        if (redirecting.sent.some((sent) => !reads(sent))) {
          went.push(look);
        }
      }
      return went;
    },
    writtenOn: async (to) => {
      allow();
      const redirecting = gitlab((sent) =>
        reads(sent)
          ? has(sent)
          : { body: null, headers: { location: to }, status: 303 }
      );
      const result = await redirecting.run(call(contract, input, fromSession));
      const hasFailed = result._tag === "Failure";
      return {
        hasFailed,
        message: hasFailed
          ? String(result.failure)
          : JSON.stringify(result.success),
        writes: redirecting.sent.filter((sent) => !reads(sent)),
      };
    },
    unasked: async () => {
      allow();
      return await failing(worker(), {});
    },
  };
};
