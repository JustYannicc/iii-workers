// What a small change from a page is held to right before it is made, where a click alone is enough for it:
// it speaks to people and not to a program, and the item is still the one and in the state the page showed.
import { given as only } from "connect/service";
import { Effect, Predicate, Schema } from "effect";
import { clicksOf, mayCommand, notSmall, SHOWN_STATE } from "item-pages";
import { ChangeRefused } from "item-pages/click";

import { SMALL } from "../contracts/items-click.ts";
import { issueAt, personOf } from "../held.ts";
import { below, fixedAt, get, mrAt } from "../requests.ts";
import { API } from "../service.ts";
import { mentionsIn } from "../texts.ts";
import { accounts } from "./accounts.ts";
import { idOf, labelOf } from "./address.ts";

type Given = Readonly<Record<string, Schema.Json>>;

/** What was changed from a page, in this worker's own scope. */
export const clicks = clicksOf("gitlab");

const NAMES: ReadonlySet<string> = new Set(SMALL);
export const isSmall = (does: string) => NAMES.has(does);

const textIn = (given: Given, field: string) => {
  const value = given[field];
  return Predicate.isString(value) ? value : undefined;
};
const textsIn = (given: Given, field: string) => {
  const value = given[field];
  return Array.isArray(value) ? value.filter(Predicate.isString) : [];
};

const isOfIssue = (given: Given, does: string) =>
  does.startsWith("issue_") || given.kind === "issue";

/** What an item is called in the record: with the page's own id, where its account is known. */
export const itemOf = (given: Given, does: string) =>
  Effect.gen(function* nameIt() {
    const account = textIn(given, "account");
    const scope = textIn(given, "project");
    const iid = Predicate.isNumber(given.iid) ? given.iid : undefined;
    const kind = isOfIssue(given, does) ? "issue" : "pull_request";
    const all = yield* accounts.pipe(Effect.orElseSucceed(() => []));
    const who = all.find((each) => each.account === account);
    return only({
      account,
      id:
        iid === undefined || scope === undefined || who === undefined
          ? undefined
          : idOf({ host: who.host, iid, kind, scope }),
      label: iid === undefined ? undefined : labelOf(kind, iid),
      scope,
    });
  });

/** More names than this are not looked up. */
const MOST_NAMES = 10;
const Person = Schema.Struct({ id: Schema.Int, username: Schema.String });
/** GitLab says it of one user alone, never in a list; service accounts are programs too. */
const Whole = Schema.Struct({ bot: Schema.optionalKey(Schema.Boolean) });

/** Whether GitLab says that a name is a person's: a group, `@all` and a name nobody has are not. */
const isPerson = (account: string | undefined, name: string) =>
  Effect.gen(function* lookUp() {
    const person = yield* personOf(account, name, Person);
    if (person === undefined) {
      return false;
    }
    const { bot } = yield* get(
      account,
      below(fixedAt(`${API}/users`), "/{id}", { id: person.id }),
      Whole
    );
    return bot === false;
  });

/** Nothing in it sets a program going, as far as GitLab says: who is named, and how a line begins. */
const speaksToPeople = (given: Given) =>
  Effect.gen(function* lookWhom() {
    const body = textIn(given, "body") ?? "";
    if (mayCommand(body)) {
      return yield* notSmall(
        "A line of it begins as a command does, which GitLab or a bot may carry out."
      );
    }
    const names = [
      ...new Set([
        ...mentionsIn(body).map((mention) => mention.slice(1)),
        ...textsIn(given, "add_assignees"),
        ...textsIn(given, "add_reviewers"),
      ]),
    ];
    if (names.length > MOST_NAMES) {
      return yield* notSmall(`It names more than ${MOST_NAMES} people.`);
    }
    const account = textIn(given, "account");
    const are = yield* Effect.all(
      names.map((name) => isPerson(account, name)),
      { concurrency: 3 }
    );
    const other = names.find((_, at) => are[at] !== true);
    if (other !== undefined) {
      return yield* notSmall(
        `It names @${other}, and GitLab does not say that this is one person: a bot may start something.`
      );
    }
  });

const There = Schema.Struct({
  iid: Schema.Int,
  state: Schema.String,
  web_url: Schema.String,
});
const otherwise = new ChangeRefused({
  code: "changed",
  said: "It is not as the page showed it any more: somebody closed, merged, opened or moved it meanwhile. Read it again. Nothing was changed.",
});

/** The same number in the same project, and as open or closed as it was shown. Its title is held to later. */
const isAsShown = (given: Given, does: string) =>
  Effect.gen(function* lookAgain() {
    const { iid, [SHOWN_STATE]: shown } = given;
    const project = textIn(given, "project");
    if (!Predicate.isNumber(iid) || project === undefined) {
      return yield* otherwise;
    }
    const at = isOfIssue(given, does)
      ? issueAt(project, iid)
      : mrAt(project, iid);
    const there = yield* get(textIn(given, "account"), at, There);
    const path = `/${project}/-/`.toLowerCase();
    const isSame =
      there.iid === iid &&
      there.state === shown &&
      decodeURI(new URL(there.web_url).pathname).toLowerCase().includes(path);
    return isSame ? undefined : yield* otherwise;
  });

/** Last of all it is looked at again: what was asked before that took a moment. */
export const holdsSmall = (given: Given, does: string) =>
  speaksToPeople(given).pipe(Effect.andThen(isAsShown(given, does)));
