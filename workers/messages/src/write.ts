// How every hub write runs: what it shows checked against the network, then, when others see it,
// the person's approval of exactly that call (person-approval) and a person's pace, then the
// backend asked with the network's ids and without what was only shown. The one exception to the
// approval is a plain text to a chat the person named as their own while it holds nobody else
// (own.ts).
import { Effect } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import type { NeedsPersonApproval } from "person-approval/contract";

import type { BackendContracts } from "./backend.ts";
import { ask } from "./backends.ts";
import { pace } from "./pace.ts";
import { checkedAccount, checkedChat, checkedPeople } from "./shown.ts";

/**
 * Who sees a write. `others`: it runs on the person's approval and keeps the pace. `text`: a
 * plain text, the same unless its chat is named as the person's own and holds nobody else.
 * `owner`: it changes only what the owner sees, so neither.
 */
export type Seen = "others" | "text" | "owner";

/**
 * The person's approval (`approve`, the handler's `requirePersonApproval`, run only here and only
 * when needed), then the pace, for a write others see that is not spared. After the checks, so a
 * call that shows the wrong chat spends no approval; before the pace, so a call nobody approved
 * spends no slot.
 */
const approvedAndPaced = <E, R>(
  seen: Seen,
  approve: Effect.Effect<unknown, E, R>,
  network: string,
  spared: boolean
) =>
  Effect.gen(function* approving() {
    if (seen === "owner") {
      return;
    }
    if (!spared) {
      yield* approve;
    }
    yield* pace(network);
  });

type Pick<I, O, E> = (contracts: BackendContracts) => FunctionSpec<I, O, E>;
type People = readonly { readonly id: string; readonly name: string }[];

export const answerOf = <A>({ answer }: { readonly answer: A }) => answer;

/** What a write in a chat shows: the chat's id, title, network and who receives it. */
export interface ShownInChat {
  readonly chat: string;
  readonly network: string;
  readonly recipients?: string;
  readonly to: string;
}

/** A write's input without what was only shown, as the backend is asked. */
export const withoutShown = <I extends ShownInChat>({
  network: _network,
  recipients: _recipients,
  to: _to,
  ...rest
}: I) => rest;

/** A write as an account without the network it only shows. */
export const withoutNetwork = <I extends { readonly network: string }>({
  network: _network,
  ...rest
}: I) => rest;

/**
 * A write in a chat: the chat and the people it names checked, then what the backend is asked
 * (`native`, which may read a file from storage, so only for a call that showed the right chat),
 * then, when it reaches others, the person's approval and the pace; then the backend asked, the
 * network's id in the chat's place.
 */
export const inChat = <
  B extends { readonly chat: string },
  O,
  E,
  AE,
  R,
  NE = never,
  NR = never,
>(
  shown: ShownInChat,
  native: Effect.Effect<B, NE, NR>,
  pick: Pick<B, O, E>,
  seen: Seen,
  approve: Effect.Effect<unknown, AE, R>,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedChat(shown);
    yield* checkedPeople(target.backend, target.account, people);
    const asked = yield* native;
    yield* approvedAndPaced(
      seen,
      approve,
      target.network,
      seen === "text" && target.alone
    );
    const answer = yield* ask(target.backend, pick, {
      ...asked,
      chat: target.native,
    });
    return { answer, backend: target.backend };
  });

/** The same, for an input that is the backend's input with what is shown beside it. */
export const plainInChat = <I extends ShownInChat, O, E, AE, R>(
  input: I,
  pick: Pick<Omit<I, "network" | "recipients" | "to">, O, E>,
  seen: Seen,
  approve: Effect.Effect<unknown, AE, R>,
  people: People = []
) =>
  inChat(
    input,
    Effect.succeed(withoutShown(input)),
    pick,
    seen,
    approve,
    people
  ).pipe(Effect.map(answerOf));

/**
 * A write as an account: the account and the people it names checked, then what the backend is
 * asked (`native`), then the person's approval and the pace. None is spared: it never goes to a
 * chat the person named as their own.
 */
export const asAccount = <
  B extends { readonly account: string },
  O,
  E,
  R,
  NE = never,
  NR = never,
>(
  shown: { readonly account: string; readonly network: string },
  native: Effect.Effect<B, NE, NR>,
  pick: Pick<B, O, E>,
  approve: Effect.Effect<unknown, NeedsPersonApproval, R>,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedAccount(shown);
    yield* checkedPeople(target.backend, target.native, people);
    const asked = yield* native;
    yield* approvedAndPaced("others", approve, target.network, false);
    const answer = yield* ask(target.backend, pick, {
      ...asked,
      account: target.native,
    });
    return { answer, backend: target.backend };
  });
