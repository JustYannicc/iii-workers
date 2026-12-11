// The handlers for an alias's contacts: who it exchanges mail with, and the reverse alias that
// writes to each of them from the alias.
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  createContact,
  deleteContact,
  listContacts,
  setContactBlocked,
} from "./contracts.ts";
import { aliasPath as alias } from "./requests.ts";
import { note, service } from "./service.ts";
import { Contact, nextPage } from "./shapes.ts";

const contact = (id: number) => `/api/contacts/${id}`;

export const listContactsLive = implement(
  listContacts,
  ({ account, alias_id, page = 0 }) =>
    service
      .send({
        account,
        method: "GET",
        path: `${alias(alias_id)}/contacts`,
        query: { page_id: page },
      })
      .pipe(
        service.as(Schema.Struct({ contacts: Schema.Array(Contact) })),
        Effect.map(({ contacts }) => ({
          contacts,
          next_page: nextPage(page, contacts.length),
        }))
      )
);

export const createContactLive = implement(
  createContact,
  ({ account, alias_id, contact: address }) =>
    service
      .send({
        account,
        body: { contact: address },
        method: "POST",
        path: `${alias(alias_id)}/contacts`,
      })
      .pipe(
        service.as(
          Schema.Struct({ ...Contact.fields, existed: Schema.Boolean })
        ),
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
      const flip = service
        .send({ account, method: "POST", path: `${contact(id)}/toggle` })
        .pipe(service.as(Schema.Struct({ block_forward: Schema.Boolean })));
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

export const deleteContactLive = implement(deleteContact, ({ account, id }) =>
  service
    .send({ account, method: "DELETE", path: contact(id) })
    .pipe(Effect.as({ id }))
);
