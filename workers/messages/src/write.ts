// How every hub write runs once its handler has the person's approval, when it needs one
// (writes.ts asks first, before anything here): what it shows checked against the network, a
// person's pace for a write others see, then the backend asked with the network's ids and without
// what was only shown.
import { Effect } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { hidingFrom } from "./agents.ts";
import type { BackendContracts } from "./backend.ts";
import { askToWrite } from "./backends.ts";
import type { NamedContact } from "./contracts.ts";
import { tag } from "./ids.ts";
import { pace } from "./pace.ts";
import { checkedAccount, checkedChat, checkedPeople } from "./shown.ts";

/**
 * Who sees a write. `others`: it keeps a person's pace (and its handler asked for the person's
 * approval first). `owner`: it changes only what the owner sees, so neither.
 */
export type Seen = "others" | "owner";

/** A person's pace, for a write others see: the pace of the account it is written as. */
const paced = (seen: Seen, network: string, account: string) =>
  seen === "owner" ? Effect.void : pace(network, account);

type Pick<I, O, E> = (contracts: BackendContracts) => FunctionSpec<I, O, E>;
type People = readonly NamedContact[];

export const answerOf = <A>({ answer }: { readonly answer: A }) => answer;

/** What a write in a chat shows: the chat's id, title, network and who receives it. */
export interface ShownInChat {
  readonly chat: string;
  readonly from: string;
  readonly network: string;
  readonly recipients?: string;
  readonly to: string;
}

/** A write's input without what was only shown, as the backend is asked. */
export const withoutShown = <I extends ShownInChat>({
  from: _from,
  network: _network,
  recipients: _recipients,
  to: _to,
  ...rest
}: I) => rest;

/** A write as an account without the network and the account's identity it only shows. */
export const withoutNetwork = <
  I extends { readonly from: string; readonly network: string },
>({
  from: _from,
  network: _network,
  ...rest
}: I) => rest;

/**
 * A write in a chat: the chat and the people it names checked, then what the backend is asked
 * (`native`, which may read a file from storage, so only for a call that showed the right chat),
 * then, when it reaches others, the pace; then the backend asked, the network's id in the chat's
 * place.
 */
export const inChat = <
  B extends { readonly chat: string },
  O,
  E,
  NE = never,
  NR = never,
>(
  shown: ShownInChat,
  native: Effect.Effect<B, NE, NR>,
  pick: Pick<B & { readonly account: string }, O, E>,
  seen: Seen,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedChat(shown);
    yield* checkedPeople(target.backend, target.account, people).pipe(
      hidingFrom(target.network)
    );
    const asked = yield* native;
    yield* paced(seen, target.network, tag(target.backend).id(target.account));
    const answer = yield* askToWrite(target.backend, pick, {
      ...asked,
      account: target.account,
      chat: target.native,
    });
    return { answer, backend: target.backend };
  });

/** The same, for an input that is the backend's input with what is shown beside it. */
export const plainInChat = <I extends ShownInChat, O, E>(
  input: I,
  pick: Pick<
    Omit<I, "from" | "network" | "recipients" | "to"> & {
      readonly account: string;
    },
    O,
    E
  >,
  seen: Seen,
  people: People = []
) =>
  inChat(input, Effect.succeed(withoutShown(input)), pick, seen, people).pipe(
    Effect.map(answerOf)
  );

/**
 * A write as an account: the account and the people it names checked, then what the backend is
 * asked (`native`), then the pace. Every one reaches others.
 */
export const asAccount = <
  B extends { readonly account: string },
  O,
  E,
  NE = never,
  NR = never,
>(
  shown: {
    readonly account: string;
    readonly from: string;
    readonly network: string;
  },
  native: Effect.Effect<B, NE, NR>,
  pick: Pick<B, O, E>,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedAccount(shown);
    yield* checkedPeople(target.backend, target.native, people).pipe(
      hidingFrom(target.network)
    );
    const asked = yield* native;
    yield* pace(target.network, tag(target.backend).id(target.native));
    const answer = yield* askToWrite(target.backend, pick, {
      ...asked,
      account: target.native,
    });
    return { answer, backend: target.backend };
  });
