// Writes a worker's src/generated-handlers.ts: one handler, written out, for every generated
// function that asks or always refuses. `pnpm check:worker` reads handlers as text, so an approval
// made in a loop would be one it cannot see. A worker's script writes the file with this, and its
// test holds the file to it, letter for letter.
import { format } from "oxfmt";

import layout from "../../../oxfmt.config.ts";
import type { OperationTable } from "./api.ts";
import { writesOf } from "./marks.ts";
import type { Marks } from "./marks.ts";

/** The name a generated contract is exported under: `api::get-issue` is `apiGetIssue`. */
export const exportName = (key: string) =>
  key
    .split(/::|-/u)
    .map((word, index) =>
      index === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`
    )
    .join("");

/** The file's text, laid out as the formatter leaves it. */
export const handlersFile = async <S, F, R>(
  tables: readonly OperationTable[],
  marks: Marks<S, F, R>
): Promise<string> => {
  const handlers = writesOf(tables).flatMap(({ key }) => {
    const mark = marks[key];
    const contract = `contracts.${exportName(key)}`;
    if (mark !== undefined && "refuses" in mark) {
      return [
        `implement(${contract}, refusing(${contract}, refusalOf(${contract})))`,
      ];
    }
    return mark !== undefined && "asks" in mark
      ? [
          `implement(${contract}, () => requirePersonApproval(${contract}).pipe(Effect.flatMap(act)))`,
        ]
      : [];
  });
  const text = `// Written by scripts/handlers.ts from src/marks.ts; do not edit. One handler per generated function
// that asks or always refuses. One that asks takes the person's approval of exactly this call
// first; \`act\` then holds the names it carries to what Atlassian says now, and sends it.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import { act, refusalOf } from "./api.ts";
import * as contracts from "./contracts/generated.ts";

export const generatedHandlers = [
${handlers.map((handler) => `${handler},`).join("\n")}
];
`;
  const { code, errors } = await format("generated-handlers.ts", text, layout);
  if (errors.length > 0) {
    throw new Error(`generated-handlers.ts: ${JSON.stringify(errors[0])}`);
  }
  return code;
};
