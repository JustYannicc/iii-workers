// What a write shows the person approving it, checked against the network before anything is
// done: the chat's title, network and who it reaches, which of the person's accounts sends it, the
// account's network, and each person's name under the id the call names. A mismatch is refused with
// NotWhatWasShown, which says what the network has only to a caller that may read it (agents.ts).
// Each check only reads.
import { isDeepStrictEqual } from "node:util";

import { Effect, Predicate } from "effect";

import { hidingFrom } from "./agents.ts";
import { fromParts } from "./approval-labels.ts";
import { ask } from "./backends.ts";
import type { NamedContact } from "./contracts.ts";
import { directoryEntry, titleOf } from "./display.ts";
import { split, tag } from "./ids.ts";
import { BackendUnavailable, BadId, NotWhatWasShown } from "./model.ts";
import type { Account } from "./model.ts";
import { isOwn, OwnChats } from "./own.ts";
import { recipientsOf } from "./recipients.ts";
import { note } from "./route.ts";

/** An account's own number, handle or name, as its backend gives it in accounts::list (`self`). */
const nameOf = (account: Account | undefined) =>
  account?.self?.phone ?? account?.self?.username ?? account?.self?.name;

/**
 * Which of the person's accounts it is, as the approval names it: its own number, handle or name
 * with the hub's id for it beside it (`+15550199 (bridges:acc)`), so two accounts of one name are
 * told apart; the hub's id alone when the backend names it no way, or could not say.
 */
export const fromOf = (account: Account | undefined, id: string) => {
  const name = nameOf(account);
  return name === undefined || name === "" || name === id
    ? id
    : `${name} (${id})`;
};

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
  people: readonly NamedContact[]
) =>
  Effect.all(
    people.map((person) =>
      Effect.gen(function* checking() {
        const lookup = person.name_lookup ?? person.name;
        const query = Predicate.isString(lookup) ? lookup : lookup.join("");
        const { people: found } = yield* ask(backend, (b) => b.people, {
          account,
          query,
        });
        const match = found.find((each) => each.id === person.id);
        // A real name from a chat may resemble a label on another network.
        // A missing directory name always needs the lookup, even in that case.
        const current =
          match === undefined
            ? undefined
            : directoryEntry(match, query, person.name_lookup !== undefined);
        if (
          current === undefined ||
          !isDeepStrictEqual(current.name_lookup, person.name_lookup)
        ) {
          return yield* new NotWhatWasShown({
            actual: current?.name ?? "nobody of that id",
            field: "person",
            id: person.id,
            shown: person.name,
          });
        }
        yield* differs(person.id, "person", person.name, current.name);
      })
    )
  ).pipe(Effect.asVoid);

/**
 * The sending account a write names (`from`), checked: its id must be exactly the hub's id for the
 * account the write is sent from (`native`, the backend's), which is what tells two accounts of one
 * name apart; a name shown beside it must be the one the backend gives that account. The backend's
 * accounts are read only for that name, from `known` when the caller has them already, so a `from`
 * of the id alone needs no accounts list.
 */
const checkedFrom = (
  id: string,
  from: string,
  backend: string,
  native: string,
  known?: readonly Account[]
) =>
  Effect.gen(function* checking() {
    const said = fromParts(from);
    yield* differsExactly(id, "from", said.id, tag(backend).id(native));
    if (said.name !== undefined) {
      const accounts =
        known ?? (yield* ask(backend, (b) => b.accounts, {})).accounts;
      yield* differs(
        id,
        "from",
        said.name,
        nameOf(accounts.find((each) => each.id === native)) ?? "no name"
      );
    }
  });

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
    // Named by its exact id in the hub's environment, and holding nobody else as the backend
    // reports it now: both, at each write. It spares only saying who receives it, never the
    // approval, which the handler asked for before any of this.
    const named = (yield* OwnChats).includes(input.chat);
    const alone = named && isOwn(chat);
    yield* Effect.gen(function* comparing() {
      yield* differs(input.chat, "network", input.network, chat.network);
      yield* differs(input.chat, "to", input.to, titleOf(chat));
      // Which of the person's accounts sends it, as the approval named it: the chat's own account.
      yield* checkedFrom(input.chat, input.from, backend, chat.account);
      // Who receives it may go unsaid only where nobody but the person does.
      if (input.recipients !== undefined || !alone) {
        // Exactly: the line reads its form, so one that only looks like it is refused.
        yield* differsExactly(
          input.chat,
          "recipients",
          input.recipients ?? "",
          recipientsOf(chat)
        );
      }
    }).pipe(hidingFrom(chat.network));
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
    const { accounts, silent_networks = [] } = yield* ask(
      backend,
      (b) => b.accounts,
      {}
    );
    const found = accounts.find((each) => each.id === native);
    if (found === undefined) {
      return yield* silent_networks.length === 0
        ? new BadId({
            id: input.account,
            reason: "no such account: messages::accounts::list has them",
          })
        : new BackendUnavailable({
            backend,
            reason:
              "a network did not answer just now, and that account is not among the others: try again in a while",
          });
    }
    yield* differs(input.account, "network", input.network, found.network).pipe(
      Effect.andThen(
        checkedFrom(input.account, input.from, backend, native, accounts)
      ),
      hidingFrom(found.network)
    );
    yield* note({ backend, network: found.network });
    return { backend, native, network: found.network };
  });
