// What a write shows the person approving it, checked against the network before anything is
// done: the chat's title, network and who it reaches, which of the person's accounts sends it, the
// account's network, and each person's name under the id the call names. A mismatch is refused with NotWhatWasShown. Each check only
// reads.
import { Effect } from "effect";

import { ask } from "./backends.ts";
import { split, tag } from "./ids.ts";
import { BadId, NotWhatWasShown } from "./model.ts";
import type { Account } from "./model.ts";
import { isOwn, OwnChats } from "./own.ts";
import { recipientsOf } from "./recipients.ts";
import { note } from "./route.ts";

/**
 * Which of the person's accounts it is, as the approval names it: its own number, handle or name as
 * its backend gives it in accounts::list (`self`), else the hub's id for it (`id`).
 */
export const identityOf = (account: Account | undefined, id: string) =>
  account?.self?.phone ?? account?.self?.username ?? account?.self?.name ?? id;

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Refuses with NotWhatWasShown when what the call shows is not what the network has. */
export const differs = (
  id: string,
  field: string,
  shown: string,
  actual: string
) =>
  same(shown, actual)
    ? Effect.void
    : Effect.fail(new NotWhatWasShown({ actual, field, id, shown }));

/** The same, for a value compared exactly, such as an etag: case and spaces count. */
export const differsExactly = (
  id: string,
  field: string,
  shown: string,
  actual: string
) =>
  shown === actual
    ? Effect.void
    : Effect.fail(new NotWhatWasShown({ actual, field, id, shown }));

/**
 * Each person a write names, checked: the account must still find them under that id with that
 * name. An id that no longer resolves to the name shown is refused.
 */
export const checkedPeople = (
  backend: string,
  account: string,
  people: readonly { readonly id: string; readonly name: string }[]
) =>
  Effect.all(
    people.map((person) =>
      Effect.gen(function* checking() {
        const { people: found } = yield* ask(backend, (b) => b.people, {
          account,
          query: person.name,
        });
        const match = found.find((each) => each.id === person.id);
        yield* differs(
          person.id,
          "person",
          person.name,
          match?.name ?? "nobody of that id"
        );
      })
    )
  ).pipe(Effect.asVoid);

/** The chat a write is about, after checking the title, network and recipients the call shows. */
export const checkedChat = (input: {
  readonly chat: string;
  readonly from: string;
  readonly network: string;
  readonly recipients?: string;
  readonly to: string;
}) =>
  Effect.gen(function* checking() {
    const { backend, native } = yield* split(input.chat);
    const { chat } = yield* ask(backend, (b) => b.chat, { chat: native });
    yield* differs(input.chat, "network", input.network, chat.network);
    yield* differs(input.chat, "to", input.to, chat.title);
    // Which of the person's accounts sends it, as the approval named it.
    const { accounts } = yield* ask(backend, (b) => b.accounts, {});
    yield* differs(
      input.chat,
      "from",
      input.from,
      identityOf(
        accounts.find((each) => each.id === chat.account),
        tag(backend).id(chat.account)
      )
    );
    // Named by its exact id in the hub's environment, and holding nobody else as the backend
    // reports it now: both, at each write. It spares only saying who receives it, never the
    // approval, which the handler asked for before any of this.
    const named = (yield* OwnChats).includes(input.chat);
    const alone = named && isOwn(chat);
    // Who receives it may go unsaid only where nobody but the person does.
    if (input.recipients !== undefined || !alone) {
      yield* differs(
        input.chat,
        "recipients",
        input.recipients ?? "",
        recipientsOf(chat)
      );
    }
    yield* note({ alone, backend, named, network: chat.network });
    return {
      account: chat.account,
      backend,
      native,
      network: chat.network,
    };
  });

/** The account a write acts as, after checking the network the call shows. */
export const checkedAccount = (input: {
  readonly account: string;
  readonly from: string;
  readonly network: string;
}) =>
  Effect.gen(function* checking() {
    const { backend, native } = yield* split(input.account);
    const { accounts } = yield* ask(backend, (b) => b.accounts, {});
    const found = accounts.find((each) => each.id === native);
    if (found === undefined) {
      return yield* new BadId({
        id: input.account,
        reason: "no such account: messages::accounts::list has them",
      });
    }
    yield* differs(input.account, "network", input.network, found.network);
    yield* differs(
      input.account,
      "from",
      input.from,
      identityOf(found, input.account)
    );
    yield* note({ backend, network: found.network });
    return { backend, native, network: found.network };
  });
