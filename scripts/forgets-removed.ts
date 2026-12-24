// A worker that polls a connected account with changes() keeps a cursor of that account's, and
// deletes it when the person removes the account: it hands the poll's `kept` to forgetsRemoved
// (packages/removed-accounts). Read from the text, as the names are written in each file.
const POLLS = /\bchanges\(\s*\{/u;
const FROM_ADAPTERS = /from ["']iii-effect-adapters\/changes["']/u;
const NAMED = /\bownerOf\(/u;
const HANDED_ON = /\.kept\b|\{ kept \}/u;

export const forgetsRemovedProblems = (
  sources: readonly { readonly path: string; readonly text: string }[]
): string[] => {
  if (
    !sources.some(({ text }) => /from ["']connect\/service["']/u.test(text))
  ) {
    return [];
  }
  const polling = sources.filter(
    ({ text }) => FROM_ADAPTERS.test(text) && POLLS.test(text)
  );
  const [first] = polling;
  if (first !== undefined && !sources.some(({ text }) => NAMED.test(text))) {
    return [
      `${first.path} keeps a cursor of a connected account with changes(), and no poll says whose it is, so it is never deleted. Fix: answer \`owner: ownerOf(…)\` from the poll, as workers/sample-service/src/events.ts does`,
    ];
  }
  return polling.flatMap(({ path, text }) =>
    HANDED_ON.test(text)
      ? []
      : [
          `${path} keeps a cursor of a connected account with changes(), and nothing deletes it when the person removes that account. Fix: answer \`owner: ownerOf(…)\` from the poll and hand \`<events>.kept\` to forgetsRemoved, as workers/sample-service/src/events.ts does`,
        ]
  );
};
