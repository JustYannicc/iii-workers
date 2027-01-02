// What a small change from the page is held to right before it is made, where a click alone is enough for
// it: it speaks to people and not to a program, and the issue is still the one and in the status the page
// showed.
import { peopleIn, textAt } from "atlassian";
import { given as only } from "connect/service";
import { Effect, Schema } from "effect";
import { clicksOf, mayCommand, notSmall, SHOWN_STATE } from "item-pages";
import { ChangeRefused } from "item-pages/click";

import { SMALL } from "../contracts/items-click.ts";
import type { Site } from "../names/reads.ts";
import { service } from "../service.ts";
import { API, siteOf } from "../site.ts";
import { idOf, scopeOf } from "./address.ts";

type Given = Readonly<Record<string, Schema.Json>>;

/** What was changed from the page, in this worker's own scope. */
export const clicks = clicksOf("jira");

const NAMES: ReadonlySet<string> = new Set(SMALL);
export const isSmall = (does: string) => NAMES.has(does);

const KEY = /^[A-Za-z]\w*-\d+$/u;
const HOST = /^[\w-]+(?:\.[\w-]+)+$/u;

/** What an issue is called in the record, with the page's own id where the call names its site's host. */
export const itemOf = (given: Given) => {
  const key = textAt(given, "key")?.toUpperCase();
  const site = textAt(given, "site")?.toLowerCase();
  const isKey = key !== undefined && KEY.test(key);
  return Effect.succeed(
    only({
      account: textAt(given, "account"),
      id:
        isKey && site !== undefined && HOST.test(site)
          ? idOf({ host: site, key })
          : undefined,
      label: isKey ? key : undefined,
      scope: isKey ? scopeOf(key) : undefined,
    })
  );
};

/** More people than this are not looked up. */
const MOST_PEOPLE = 10;
/** Atlassian's word for somebody's own account; an app's is `app`, a customer's `customer`. */
const PERSON = "atlassian";
const Somebody = Schema.Struct({
  accountType: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const isPerson = (accountId: string, at: Site) =>
  at.send({ method: "GET", path: `${API}/user`, query: { accountId } }).pipe(
    service.as(Somebody),
    Effect.map(({ accountType }) => accountType === PERSON)
  );

/** Nothing in it sets a program going, as far as Jira says: who is named, and how a line begins. */
const speaksToPeople = (given: Given, at: Site) =>
  Effect.gen(function* lookWhom() {
    if (mayCommand(textAt(given, "text") ?? "")) {
      return yield* notSmall(
        "A line of it begins as a command does, which an automation may carry out."
      );
    }
    const ids = peopleIn(given, ["assignee_id"]) ?? [];
    if (ids.length > MOST_PEOPLE) {
      return yield* notSmall(`It names more than ${MOST_PEOPLE} people.`);
    }
    const are = yield* Effect.all(
      ids.map((id) => isPerson(id, at)),
      { concurrency: 3 }
    );
    if (are.includes(false)) {
      return yield* notSmall(
        "It names somebody Jira does not call a person: an app may start something."
      );
    }
  });

const There = Schema.Struct({
  fields: Schema.Struct({ status: Schema.Struct({ name: Schema.String }) }),
  key: Schema.String,
});
const otherwise = new ChangeRefused({
  code: "changed",
  said: "It is not as the page showed it any more: somebody moved it meanwhile. Read it again. Nothing was changed.",
});

/** The same key, so still in its project, and in the status it was shown in. Its title is held to later. */
const isAsShown = (given: Given, key: string, at: Site) =>
  Effect.gen(function* lookAgain() {
    const there = yield* at
      .send({ method: "GET", ...at.issue(key), query: { fields: "status" } })
      .pipe(service.as(There));
    const isSame =
      there.key === key && there.fields.status.name === given[SHOWN_STATE];
    return isSame ? undefined : yield* otherwise;
  });

/** Last of all it is looked at again: what was asked before that took a moment. */
export const holdsSmall = (given: Given) =>
  Effect.gen(function* hold() {
    const key = textAt(given, "key");
    if (key === undefined) {
      return yield* otherwise;
    }
    const at = yield* siteOf(
      only({ account: textAt(given, "account"), site: textAt(given, "site") }),
      { issue: key }
    );
    yield* speaksToPeople(given, at);
    return yield* isAsShown(given, key, at);
  });
