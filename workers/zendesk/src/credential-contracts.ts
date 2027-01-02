// Zendesk's own credentials, as an admin sees them in Admin Center: API tokens, OAuth clients and
// the sign-ins they gave out. Listing, editing and removing them works. Each handler copies out
// only the fields its output names, so no token or secret is returned; connect also withholds
// `secret`, `full_token` and `refresh_token` from every answer. Zendesk ended API tokens: none
// can be created since 2026-10-27, and every remaining one is turned off on 2027-04-30.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { isWrittenOut, WRITTEN_OUT, writtenOut } from "./addresses.ts";
import { asking, AskFailure, changesNothing } from "./asking.ts";
import { personSaid } from "./on-ticket.ts";
import { service } from "./service.ts";
import { ZendeskId } from "./shapes.ts";
import { fitted, fittedOrBrief, listing, quoted, whole } from "./words.ts";

const { account, Failure } = service;
const addresses = (uris: readonly string[]) =>
  uris.map((uri) => whole(writtenOut(uri))).join(", ");
const Removed = Schema.Struct({ removed: Schema.Boolean });
const Complete = Schema.Boolean.annotate({
  description:
    "false when the list was cut after 2000 entries; true when it is all of them.",
});

export const listApiTokens = defineFunction({
  title: "List API tokens",
  description:
    "Lists the Zendesk account's API tokens: which exist, what each is for, who made it, when it was last used, whether it is active. Admins only; never a token's value. Zendesk turns every API token off on 2027-04-30 and drops these calls then.",
  error: Failure,
  id: "zendesk::api-tokens::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    tokens: Schema.Array(
      Schema.Struct({
        active: Schema.Boolean,
        assigned_user_id: Schema.NullOr(Schema.Int).annotate({
          description: "The agent or admin it was made for, if it was for one.",
        }),
        created_at: Schema.String,
        description: Schema.String,
        id: Schema.Int,
        last_used_at: Schema.NullOr(Schema.String).annotate({
          description: "When it last signed a request in; null for never.",
        }),
        made_by: Schema.NullOr(Schema.String).annotate({
          description:
            "Who made it, by email address, or by name when Zendesk has none.",
        }),
      })
    ),
  }),
  readOnly: true,
});

const NOW =
  "The person reads it when approving, and nothing changes when Zendesk has it otherwise.";
const Said = Schema.String.check(Schema.isMinLength(1));

const DAY = /^\d{4}-\d{2}-\d{2}(?:$|T)/u;
/** The day of a time Zendesk gives: a token in use moves by the minute. */
export const dayOf = (time: string) => time.slice(0, 10);

const tokenNameNow = Schema.String.annotate({
  description: `What the token is called now, from zendesk::api-tokens::list. ${NOW}`,
});
const clientNameNow = Said.annotate({
  description: `What the client is called now, from zendesk::oauth-clients::list. ${NOW}`,
});

export const { contract: deleteApiToken, describe: describeDeleteApiToken } =
  asking({
    title: "Delete an API token",
    description:
      "Removes a Zendesk API token, for good, so whatever used it can no longer reach the account. Zendesk removes only a token that is off, so an active one is turned off first.",
    error: AskFailure,
    id: "zendesk::api-tokens::delete",
    input: Schema.Struct({
      account,
      assigned_to_now: Schema.optionalKey(
        Said.annotate({
          description: `Whom it was made for, by email address (zendesk::users::get of the list's assigned_user_id), or by name when Zendesk has none; leave out when the list gives nobody. ${NOW}`,
        })
      ),
      created_now: Said.annotate({
        description: `When it was made, as zendesk::api-tokens::list gives it. ${NOW}`,
      }),
      description_now: tokenNameNow,
      id: ZendeskId,
      last_used_now: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(DAY)).annotate({
          description: `The day it was last used, or the list's last_used_at; leave out when that is null. ${NOW} Its day alone is compared.`,
        })
      ),
      made_by_now: Schema.optionalKey(
        Said.annotate({
          description: `Who made it, as the list's made_by gives it; leave out when that is null. ${NOW}`,
        })
      ),
    }),
    line: (input) => {
      const {
        assigned_to_now: assigned,
        last_used_now: used,
        made_by_now: maker,
      } = input;
      return fitted(
        (most) =>
          `Delete FOR GOOD the Zendesk API token ${whole(input.description_now)} (${input.id}), made ${whole(input.created_now)} ${maker === undefined ? "by nobody Zendesk names" : `by ${personSaid(maker, most)}`}${assigned === undefined ? "" : ` for ${personSaid(assigned, most)}`}, ${used === undefined ? "NEVER used" : `last used ${dayOf(used)}`}: everything signing in with it stops at once`,
        input.account
      );
    },
    output: Removed,
  });

export const { contract: updateApiToken, describe: describeUpdateApiToken } =
  asking({
    title: "Change an API token",
    description:
      "Renames a Zendesk API token, or turns it off or on: off, whatever uses it can no longer reach the account, and Zendesk deletes it for good once it was off for 60 days; on, whoever holds it can again.",
    error: AskFailure,
    id: "zendesk::api-tokens::update",
    input: Schema.Struct({
      account,
      active: Schema.optionalKey(Schema.Boolean),
      description: Schema.optionalKey(Said),
      description_now: tokenNameNow,
      id: ZendeskId,
    }),
    line: (input) => {
      const access =
        input.active === true
          ? "turn it ON, so whoever holds it can reach the account"
          : "turn it OFF, so whatever uses it is cut off";
      // https://support.zendesk.com/hc/en-us/articles/10840968198042
      const later =
        input.active === false
          ? ". Off for 60 days, Zendesk deletes it for good"
          : "";
      return fitted(
        (most) =>
          `Change the Zendesk API token ${whole(input.description_now)} (${input.id}): ${listing(
            input.active !== undefined && access,
            input.description !== undefined &&
              `rename it to ${quoted(input.description, most)}`
          )}${later}`,
        input.account
      );
    },
    output: Schema.Struct({
      active: Schema.Boolean,
      description: Schema.String,
      id: Schema.Int,
    }),
    wrong: (input) =>
      changesNothing(Object.keys(input), ["account", "description_now", "id"]),
  });

export const listOAuthClients = defineFunction({
  title: "List apps that can sign in",
  description:
    "Lists the Zendesk account's OAuth clients: name, client id and where each may send people back. Never a client secret.",
  error: Failure,
  id: "zendesk::oauth-clients::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    complete: Complete,
    clients: Schema.Array(
      Schema.Struct({
        created_at: Schema.String,
        id: Schema.Int,
        company: Schema.NullOr(Schema.String),
        identifier: Schema.String.annotate({ description: "The client id." }),
        name: Schema.String,
        redirect_uris: Schema.Array(Schema.String),
        user_id: Schema.NullOr(Schema.Int).annotate({
          description: "The admin who made it.",
        }),
      })
    ),
  }),
  readOnly: true,
});

export const {
  contract: deleteOAuthClient,
  describe: describeDeleteOAuthClient,
} = asking({
  title: "Delete an app for sign-in",
  description:
    "Removes a Zendesk OAuth client, for good; every sign-in made through it stops working, everybody's: zendesk::oauth-tokens::list with all says whose those are. If it is the client connect signs in with for this Zendesk, this account's own connection ends too, until an admin makes a new client and the operator gives it to connect.",
  error: AskFailure,
  id: "zendesk::oauth-clients::delete",
  input: Schema.Struct({
    account,
    company_now: Schema.optionalKey(
      Said.annotate({
        description: `The company it says it is of; leave out when the list gives none. ${NOW}`,
      })
    ),
    id: ZendeskId,
    identifier_now: Said.annotate({
      description: `Its client id, as the list gives it. ${NOW}`,
    }),
    made_by_now: Schema.optionalKey(
      Said.annotate({
        description: `Who made it, by email address (zendesk::users::get of the list's user_id), or by name when Zendesk has none; leave out when the list gives nobody. ${NOW}`,
      })
    ),
    name_now: clientNameNow,
  }),
  line: (input) =>
    fitted((most) => {
      const known = listing(
        input.company_now !== undefined && `of ${whole(input.company_now)}`,
        input.made_by_now !== undefined &&
          `made by ${personSaid(input.made_by_now, most)}`
      );
      return `Delete FOR GOOD the Zendesk OAuth client ${whole(input.name_now)} (${whole(input.identifier_now)}, ${input.id})${known === "" ? "" : ` ${known}`}: everything signing in with it stops at once, iii too if it is iii's${known === "" ? ". Zendesk names no company or maker" : ""}`;
    }, input.account),
  output: Removed,
});

/** What a new list of addresses does to the old one, whose place it takes. */
const swapped = (
  now: readonly string[],
  then: readonly string[],
  isBrief: boolean
) => {
  const added = then.filter((uri) => !now.includes(uri));
  const gone = now.filter((uri) => !then.includes(uri));
  const kept = then.length - added.length;
  return listing(
    added.length > 0 && `send sign-ins to ${addresses(added)}`,
    gone.length > 0 &&
      `NO LONGER to ${addresses(gone)}${isBrief ? "" : ", where they then fail"}`,
    kept > 0 && `the other ${kept === 1 ? "address stays" : `${kept} stay`}`
  );
};

export const {
  contract: updateOAuthClient,
  describe: describeUpdateOAuthClient,
} = asking({
  title: "Change an app for sign-in",
  description:
    "Changes a Zendesk OAuth client's name or the addresses it may send people back to, which decide who receives a sign-in made through it. Its limit on scopes, company, description and whether its tokens expire are sent again as they were, and so are its kind and its assignee_id, the agent it acts as, where Zendesk shows them; where it does not, it may reset them, which the person reads. Never shows its secret.",
  error: AskFailure,
  id: "zendesk::oauth-clients::update",
  input: Schema.Struct({
    account,
    id: ZendeskId,
    name: Schema.optionalKey(Said),
    name_now: clientNameNow,
    redirect_uris: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Every address it may send people back to from now on, in place of all it has: one left out no longer works. A new one is https, or http on localhost, and written as a browser has it: a host with other than plain letters in its xn-- form. The person reads which are added and which go.",
      })
    ),
    redirect_uris_now: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: `Every address it may send people back to now; needed with redirect_uris. ${NOW}`,
      })
    ),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Change the Zendesk OAuth client ${whole(input.name_now)} (${input.id}): ${listing(
          input.name !== undefined &&
            `rename it to ${quoted(input.name, most)}`,
          input.redirect_uris !== undefined &&
            swapped(input.redirect_uris_now ?? [], input.redirect_uris, isBrief)
        )}. ${isBrief ? "May reset its kind and agent" : "Zendesk may reset its kind and which agent it acts as"}`,
      input.account
    ),
  output: Schema.Struct({
    id: Schema.Int,
    identifier: Schema.String,
    name: Schema.String,
    redirect_uris: Schema.Array(Schema.String),
  }),
  wrong: (input) => {
    const { redirect_uris: then, redirect_uris_now: now } = input;
    if ([then, now].some((uris = []) => new Set(uris).size < uris.length)) {
      return "it names an address twice";
    }
    // One the client has already stays as it is.
    const added = (then ?? []).filter((uri) => now?.includes(uri) !== true);
    if (!added.every(isWrittenOut)) {
      return WRITTEN_OUT;
    }
    if (
      then !== undefined &&
      then.length === now?.length &&
      then.every((uri) => now.includes(uri))
    ) {
      return "redirect_uris holds just what the client has: leave both out";
    }
    return (
      changesNothing(Object.keys(input), [
        "account",
        "id",
        "name_now",
        "redirect_uris_now",
      ]) ??
      ((then === undefined) === (now === undefined)
        ? undefined
        : "redirect_uris and redirect_uris_now go together")
    );
  },
});

export const listOAuthTokens = defineFunction({
  title: "List app sign-ins",
  description:
    "Lists the sign-ins OAuth clients hold on the Zendesk account: which client, whose, with what scopes, last used when. The person's own unless all is true, which admins may ask for. Never a token.",
  error: Failure,
  id: "zendesk::oauth-tokens::list",
  input: Schema.Struct({
    account,
    all: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true for every user's sign-ins on the account (admins only); the person's own unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    complete: Complete,
    tokens: Schema.Array(
      Schema.Struct({
        client_id: Schema.NullOr(Schema.Int),
        created_at: Schema.String,
        id: Schema.Int,
        scopes: Schema.Array(Schema.String),
        used_at: Schema.NullOr(Schema.String),
        user_id: Schema.NullOr(Schema.Int),
      })
    ),
  }),
  readOnly: true,
});

export const {
  contract: revokeOAuthToken,
  describe: describeRevokeOAuthToken,
} = asking({
  title: "Revoke an app's sign-in",
  description:
    "Ends one sign-in an OAuth client holds on the Zendesk account, the person's own or, for an admin, somebody else's, as removing an app from a profile does. If it is the sign-in connect holds for this account, this account's own connection ends too, until the person signs in again.",
  error: AskFailure,
  id: "zendesk::oauth-tokens::revoke",
  input: Schema.Struct({
    account,
    client_name: Said.annotate({
      description: `What the client holding it is called, from zendesk::oauth-clients::list. ${NOW}`,
    }),
    id: ZendeskId,
    user_email: Said.annotate({
      description: `Whose sign-in it is, by email address (zendesk::users::get), or by name when Zendesk has none. ${NOW}`,
    }),
  }),
  line: (input) =>
    fitted(
      (most) =>
        `End the sign-in of ${personSaid(input.user_email, most)} through ${whole(input.client_name)} at Zendesk (${input.id}): that app can no longer act for them until they sign in again. When it is connect's, this account has to sign in again too`,
      input.account
    ),
  output: Removed,
});
