// Whose eyes one item is read with: an account on the item's GitLab, and never one on another.
import { Effect } from "effect";

import { ItemsFailed } from "../contracts/items-format.ts";
import { accounts } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import { addressIn, notAnId } from "./address.ts";
import type { Address } from "./address.ts";
import { invalid } from "./problems.ts";

const accountOn = (
  all: readonly Account[],
  { host }: Address,
  account: string | undefined
) => {
  const there = all.filter(
    (each) =>
      each.host === host && (account === undefined || each.account === account)
  );
  const [waiting] = there.flatMap(({ failure }) => failure ?? []);
  const works = there.filter(({ failure }) => failure === undefined);
  if (works.length > 0) {
    return Effect.succeed(works);
  }
  return Effect.fail(
    waiting ??
      new ItemsFailed({
        code: "not_signed_in",
        said: `No GitLab account${account === undefined ? "" : ` ${account}`} on ${host} is connected.`,
      })
  );
};

/** The first answer of the accounts that can see it: the next one is asked for what one does not see. */
export const asked = <A, R>(
  id: string,
  account: string | undefined,
  read: (who: Account, address: Address) => Effect.Effect<A, ItemsFailed, R>
) =>
  Effect.gen(function* inTurn() {
    const address = addressIn(id);
    if (address === undefined) {
      return yield* notAnId;
    }
    const there = yield* accountOn(yield* accounts, address, account);
    let failure = invalid("Nobody could be asked.");
    for (const who of there) {
      const answer = yield* Effect.result(read(who, address));
      if (answer._tag === "Success") {
        return answer.success;
      }
      ({ failure } = answer);
      if (failure.code !== "not_found" && failure.code !== "forbidden") {
        break;
      }
    }
    return yield* failure;
  });
