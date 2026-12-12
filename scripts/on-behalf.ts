// A function that acts in a person's name keeps to `person-approval` (AGENTS.md): one that spends
// or sends to someone else runs only on the person's approval of exactly that call, and one that
// sends to the person themselves takes the recipient from their account. The contract says which
// (`onBehalf`), and the handler's source has to match it. Pure, so the rule is tested without a
// worker on disk; check-worker.ts reads the workers.
import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";

/** A function as this rule reads it: its export name in `src/contracts.ts` and its contract. */
export interface ActsFor {
  /** The name `src/contracts.ts` exports it under. */
  readonly name: string;
  readonly id: string;
  readonly onBehalf: OnBehalf | undefined;
  /** Whether it names a describe function (`approvalDescribe`). */
  readonly describes: boolean;
  /** Its failures' JSON Schema, as text: where a failure's tag shows. */
  readonly errors: string;
}

const escape = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/** Whether `source` calls `fn(name…` or `fn(name.id…`, across line breaks. */
const calls = (source: string, fns: readonly string[], name: string) =>
  new RegExp(
    `\\b(?:${fns.join("|")})\\(\\s*${escape(name)}(?:\\.id)?\\b`,
    "u"
  ).test(source);

const APPROVAL = ["requirePersonApproval", "spend"];

/** The source of the handler `implement(<name>, …)` defines, up to the next `implement(`. */
const handlerOf = (source: string, name: string) => {
  const start = new RegExp(`\\bimplement\\(\\s*${escape(name)}\\b`, "u").exec(
    source
  );
  if (start === null) {
    return "";
  }
  const rest = source.slice(start.index + start[0].length);
  const next = rest.search(/\bimplement\(/u);
  return next === -1 ? rest : rest.slice(0, next);
};

/** The problems of the functions of one worker, given all of its source but the contracts. */
export const onBehalfProblems = (
  functions: readonly ActsFor[],
  source: string
): string[] =>
  functions.flatMap((fn) => {
    const approves = calls(source, APPROVAL, fn.name);
    if (fn.onBehalf === "spends" || fn.onBehalf === "sends") {
      return [
        ...(approves
          ? []
          : [
              `${fn.id} is marked onBehalf: "${fn.onBehalf}", but no handler calls requirePersonApproval(${fn.name}) or a quote store's spend(${fn.name}, …). Fix: start its handler with \`yield* requirePersonApproval(${fn.name})\` (person-approval)`,
            ]),
        ...(fn.errors.includes("NeedsPersonApproval")
          ? []
          : [
              `${fn.id} is marked onBehalf: "${fn.onBehalf}", but NeedsPersonApproval is not among its failures. Fix: add NeedsPersonApproval from person-approval/contract to its error`,
            ]),
        ...(fn.describes
          ? []
          : [
              `${fn.id} is marked onBehalf: "${fn.onBehalf}", but names no describe function, so the person reads raw arguments. Fix: approvalDescribe: describeId(${fn.name}), with describeContract and implementDescription saying what, which account and how much (person-approval)`,
            ]),
      ];
    }
    if (fn.onBehalf === "sends_to_person") {
      return /\bthePerson\(/u.test(handlerOf(source, fn.name))
        ? []
        : [
            `${fn.id} is marked onBehalf: "sends_to_person", but its handler (implement(${fn.name}, …)) does not call thePerson. Fix: send to \`(yield* thePerson({ service, account })).id\`, never to a recipient from its arguments (person-approval)`,
          ];
    }
    return approves
      ? [
          `${fn.id} asks for a person's approval but is not marked. Fix: onBehalf: "spends" or "sends" in its contract`,
        ]
      : [];
  });
