// A function that asks a person is held to the line they read by the `input` that `asked` or
// `askedWithTotals` returned with it (person-approval/line): it refuses what the line cannot say, and
// says of a line that can leave names out that every call has to be shown whole. Any other input
// switches both off without a word. The contracts are read as they are loaded; the source only where a
// line is used and its input is not. Pure, so the rule is tested without a worker on disk;
// check-worker.ts reads the worker.
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { madeIn } from "../packages/person-approval/src/line-made.ts";
import { codeOnly, escape } from "./code-text.ts";

const FIX =
  "Fix: input: <asked>.input in its contract, and <asked>.described in its describeContract, both of the same asked(<struct>, <line>) or askedWithTotals(…)";

const WHY =
  "so nothing refuses a call that line cannot say, nor asks that the person was shown the whole call where the line can leave names out";

const contractProblems = (contracts: readonly AnySpec[]) => {
  const describers = new Set(
    contracts.flatMap(({ approvalDescribe, id }) => [
      ...(approvalDescribe === undefined ? [] : [approvalDescribe]),
      `${id}::describe`,
    ])
  );
  return contracts
    .filter(({ id }) => !describers.has(id))
    .flatMap(({ approvalDescribe, id, json }) => {
      // The input that runs: `{ ...contract, input }` without defineFunction keeps the one before.
      const own = madeIn(json.input.ast);
      if (own.some(({ as }) => as === "described")) {
        return [
          `${id} takes the described of asked(…), which is for its describe function: it takes every call, also one that is to be refused. ${FIX}`,
        ];
      }
      const describer = contracts.find(
        (one) => one.id === (approvalDescribe ?? `${id}::describe`)
      );
      // Either of its two tells that the person reads a line of `asked`.
      const read =
        describer === undefined
          ? []
          : [describer.input, describer.json.input].flatMap(({ ast }) =>
              madeIn(ast)
            );
      return read.every(({ by }) => own.some((one) => one.by === by))
        ? []
        : [
            `${id}: the person reads a line of asked(…), and its input is not the one that asked returned, ${WHY}. ${FIX}`,
          ];
    });
};

/** `const invite = asked(…)`, or `const { input, line } = askedWithTotals(…)`. */
const ASKED =
  /\bconst\s+(?:(?<name>[\w$]+)|\{(?<parts>[^}]*)\})\s*(?::[^=;]+)?=\s*asked(?:WithTotals)?\s*(?:<[^(]*>)?\s*\(/gu;

/** What stands before brackets that call nothing. */
const NO_CALL = new Set(
  "await case catch for function if in instanceof of return switch typeof void while yield".split(
    " "
  )
);

/** The names a value goes by in the code: its own, and those of `const other = commit;`. */
const namesOf = (
  code: string,
  name: string,
  seen = new Set<string>()
): ReadonlySet<string> => {
  if (!seen.has(name)) {
    seen.add(name);
    for (const { groups } of code.matchAll(
      new RegExp(
        `\\bconst\\s+(?<other>[\\w$]+)\\s*=\\s*${escape(name)}\\s*;`,
        "gu"
      )
    )) {
      namesOf(code, groups?.other ?? name, seen);
    }
  }
  return seen;
};

/**
 * Whether a value is handed to a function by its name, as `contractFor(commit)`: what becomes of it
 * there is seen on the contract alone. A parameter of that name is none, nor is `if (commit)`.
 */
const isHandedOn = (code: string, name: string) =>
  [
    ...code.matchAll(
      new RegExp(
        `(?<callee>[\\w$]*)\\s*\\(\\s*(?:[^()]*,\\s*)?${escape(name)}\\s*(?:,[^()]*)?\\)(?<body>\\s*(?:=>|\\{))?`,
        "gu"
      )
    ),
  ].some(({ groups }) => {
    const { body, callee = "" } = groups ?? {};
    return callee !== "" && !NO_CALL.has(callee) && body === undefined;
  });

/** Where a value stands in the code by its name; `typeof commit.input.Type` names a type instead. */
const valueOf = (name: string) => `(?<!\\btypeof\\s+)\\b${escape(name)}\\s*`;

/** A line that is used beside a contract with another input, where no contract shows it. */
const sourceProblems = (sources: readonly { readonly text: string }[]) => {
  const code = sources.map(({ text }) => codeOnly(text)).join("\n");
  const says = (pattern: string) => new RegExp(pattern, "u").test(code);
  const uses = (name: string, part: string) => {
    const asked = valueOf(name);
    return (
      // `commit.input`, `commit?.input`
      says(`${asked}\\??\\.\\s*${part}\\b`) ||
      // `const { input } = commit;`
      says(`\\{[^{}]*\\b${part}\\b[^{}]*\\}\\s*=\\s*${asked};`)
    );
  };
  const usesInput = (name: string) => {
    const asked = valueOf(name);
    return (
      uses(name, "input") ||
      // `commit["input"]`: the code has no texts, so any part named so is taken for the input.
      says(`${asked}\\[`) ||
      // `{ ...commit }`: its input goes along.
      says(`\\.\\.\\.\\s*${asked}[,}]`) ||
      isHandedOn(code, name)
    );
  };
  return [...code.matchAll(ASKED)].flatMap(({ groups }) => {
    const { name, parts = "" } = groups ?? {};
    const names = name === undefined ? [] : [...namesOf(code, name)];
    const has = (part: string) =>
      new RegExp(`(?:^|,)\\s*${part}\\b`, "u").test(parts) ||
      names.some((each) => uses(each, part));
    const isUsed = has("input") || names.some(usesInput);
    return !isUsed && (has("line") || has("described"))
      ? [
          `${name ?? `{${parts}}`} = asked(…) gives the person a line, and its input is used nowhere, ${WHY}. ${FIX}`,
        ]
      : [];
  });
};

/** The contracts and lines of one worker that are not held to each other. */
export const lineHeldProblems = (
  contracts: readonly AnySpec[],
  sources: readonly { readonly text: string }[]
): string[] => [...contractProblems(contracts), ...sourceProblems(sources)];
