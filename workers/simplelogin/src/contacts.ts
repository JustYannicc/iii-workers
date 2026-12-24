// The handlers for an alias's contacts: who it exchanges mail with, and the reverse alias that
// writes to each of them from the alias.
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  createContact,
  deleteContact,
  describeDeleteContact,
  listContacts,
  NotWhatWasApproved,
  setContactBlocked,
} from "./contracts.ts";
import { contactDeletion } from "./contracts/aliases.ts";
import { aliasAt as alias, contactsPage, readAlias } from "./requests.ts";
import type { Account } from "./requests.ts";
import { note, send, service } from "./service.ts";
import { Contact, nextPage } from "./shapes.ts";

const contact = (id: number, rest: "" | "/toggle" = "") => ({
  params: { id },
  path: `/api/contacts/{id}${rest}`,
});

export const listContactsLive = implement(
  listContacts,
  ({ account, alias_id, page = 0 }) =>
    contactsPage(account, alias_id, page).pipe(
      Effect.map((contacts) => ({
        contacts,
        next_page: nextPage(page, contacts.length),
      }))
    )
);

export const createContactLive = implement(
  createContact,
  ({ account, alias_id, contact: address }) =>
    send({
      account,
      body: { contact: address },
      method: "POST",
      ...alias(alias_id, "/contacts"),
    }).pipe(
      service.as(Schema.Struct({ ...Contact.fields, existed: Schema.Boolean })),
      Effect.map(({ existed, ...made }) => ({ contact: made, existed })),
      Effect.tap(({ contact: made, existed }) =>
        note({ contact: made.id, existed })
      )
    )
);

// SimpleLogin only flips a contact, and has no way to read one contact alone: it is flipped,
// and flipped back if it was already as asked.
export const setContactBlockedLive = implement(
  setContactBlocked,
  ({ account, blocked, id }) =>
    Effect.gen(function* setBlocked() {
      const flip = send({
        account,
        method: "POST",
        ...contact(id, "/toggle"),
      }).pipe(service.as(Schema.Struct({ block_forward: Schema.Boolean })));
      const first = yield* flip;
      if (first.block_forward === blocked) {
        yield* note({ changed: true, contact: id });
        return { blocked, id };
      }
      // Flipped the wrong way: if flipping back fails, the contact is left as it was not asked.
      const second = yield* flip.pipe(
        Effect.mapError(
          (failure) =>
            new UnexpectedAnswer({
              reason: `contact ${id} was flipped to ${blocked ? "unblocked" : "blocked"} and flipping it back failed (${failure._tag}); read it with simplelogin::contacts::list and set it again`,
              service: service.service.name,
            })
        )
      );
      yield* note({ changed: false, contact: id });
      return { blocked: second.block_forward, id };
    })
);

/** A contact's address by its id, "" when the alias has none: they are only listed, 20 at a time. */
const contactOf = (
  account: Account,
  aliasId: number,
  id: number,
  page = 0
): Effect.Effect<
  string,
  Effect.Error<ReturnType<typeof contactsPage>>,
  Effect.Services<ReturnType<typeof contactsPage>>
> =>
  contactsPage(account, aliasId, page).pipe(
    Effect.flatMap((contacts) => {
      const next = nextPage(page, contacts.length);
      const found = contacts.find((one) => one.id === id);
      return found === undefined && next !== null
        ? contactOf(account, aliasId, id, next)
        : Effect.succeed(found?.contact ?? "");
    })
  );

export const deleteContactLive = implement(
  deleteContact,
  ({ account, alias_id, alias_now, contact_now, id }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteContact);
      const { email } = yield* readAlias(account, alias_id);
      if (email !== alias_now) {
        return yield* new NotWhatWasApproved({ id: alias_id, what: "alias" });
      }
      if ((yield* contactOf(account, alias_id, id)) !== contact_now) {
        return yield* new NotWhatWasApproved({ id, what: "contact" });
      }
      yield* send({ account, method: "DELETE", ...contact(id) });
      return { id };
    })
);

export const describeDeleteContactLive = implementDescription(
  describeDeleteContact,
  contactDeletion.line
);
