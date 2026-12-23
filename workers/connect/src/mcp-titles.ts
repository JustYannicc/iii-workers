// What each of an MCP server's accounts is called on the page: the name the person gave it, else a
// label they typed, else the service's own name, numbered from the second on. Shared by the page
// and by Rename, which refuses a title another account shows. No engine here.
import { isOwnLabel } from "./own-label.ts";

interface Named {
  readonly label: string;
  readonly title?: string | undefined;
}

/** By number, so that main-2 comes before main-10. */
const inOrder = new Intl.Collator("en", { numeric: true });

/** The number a label nobody typed carries: 1 for main, 2 for main-2. */
const numberOf = (label: string) => Number(/\d+$/u.exec(label)?.[0] ?? 1);

/**
 * Every account's title by its label. An account nobody named keeps its label's number, so its
 * title does not move to another account when one is removed; a number in use is passed over.
 */
export const mcpTitles = (
  service: string,
  accounts: readonly Named[]
): ReadonlyMap<string, string> => {
  const titles = new Map<string, string>();
  const unnamed: string[] = [];
  for (const { label, title } of accounts) {
    if (title === undefined && isOwnLabel(label)) {
      unnamed.push(label);
    } else {
      titles.set(label, title ?? label);
    }
  }
  const used = new Set(titles.values());
  for (const label of unnamed.toSorted(inOrder.compare)) {
    let number = numberOf(label);
    const titled = () => (number === 1 ? service : `${service} ${number}`);
    while (used.has(titled())) {
      number += 1;
    }
    used.add(titled());
    titles.set(label, titled());
  }
  return titles;
};
