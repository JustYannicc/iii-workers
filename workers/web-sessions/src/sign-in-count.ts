// How often an account's sign-in changed hands since this process started: a sign-in that connected
// it, or its removal. Whoever asked the person about an account can tell with it whether their
// answer is still about the same one. In memory like the questions themselves (brought.ts).
import { accountKey } from "./records.ts";

const counts = new Map<string, number>();

export const signInsOf = (site: string, account: string): number =>
  counts.get(accountKey(site, account)) ?? 0;

export const countSignIn = (site: string, account: string) => {
  counts.set(accountKey(site, account), signInsOf(site, account) + 1);
};
