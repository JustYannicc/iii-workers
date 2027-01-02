// What a click on the page of issues does. Each change is one function that asks the person, without the
// question: the same input, read by the same contract, and the same code after the approval (`acts` of each
// module). A change takes only its own fields, so what the log says was done is what was done.
import { looked, namesGiven, peopleIn, readable, textAt } from "atlassian";
import { given as only } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { change, clicked, readBy } from "item-pages";
import type { Steps } from "item-pages";
import { ChangeRefused } from "item-pages/click";

import { acts as comments } from "../comments.ts";
import {
  changeItem,
  createComment,
  deleteComment,
  listClicks,
  transitionIssue,
  updateComment,
  updateIssue,
} from "../contracts.ts";
import { acts as issues } from "../issues.ts";
import { isRequest } from "../names/issues.ts";
import { people } from "../names/reads.ts";
import { settings } from "../settings.ts";
import { siteOf } from "../site.ts";
import { CUSTOMER } from "../visibility.ts";
import { offeredFor, takenBy } from "./moves.ts";
import { clicks, holdsSmall, isSmall, itemOf } from "./small.ts";

type Given = Readonly<Record<string, Schema.Json>>;
const fieldsIn = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json)
);
const invalid = (said: string) =>
  new ChangeRefused({ code: "invalid", said: `${said} Nothing was changed.` });

/** Stands for a name that is not known yet, only while the rest of a call is read. */
const SOMEBODY = "A";
/**
 * With the names of the people it gives something to or mentions, where the page did not send them: it
 * knows somebody by the id that was chosen. They are Jira's own, read now, so of these the function's check
 * says only that the ids are there; every other name is still the one the page was shown. Nobody is asked
 * for them before the function's own contract took everything else, the issue's key above all.
 */
const withPeople =
  <I>(spec: Pick<FunctionSpec<I, unknown, unknown>, "json">) =>
  (given: Given) =>
    Effect.gen(function* addPeople() {
      const ids = peopleIn(given, ["assignee_id"]) ?? [];
      if (ids.length === 0 || namesGiven(given, "people").length > 0) {
        return given;
      }
      const names = Option.getOrElse(fieldsIn(given.names), () => ({}));
      yield* readBy(spec, {
        ...given,
        names: { ...names, people: ids.map(() => SOMEBODY) },
      });
      const at = yield* siteOf(
        only({
          account: textAt(given, "account"),
          site: textAt(given, "site"),
        }),
        { issue: textAt(given, "key") ?? "" }
      );
      const found = yield* people(ids, at);
      return found === undefined
        ? given
        : { ...given, names: { ...names, people: found } };
    });

/** What every one of them names the issue with. */
const THING = ["account", "key", "names", "site"];

const ofIssue = (...takes: readonly string[]) =>
  change({
    act: issues.update,
    fill: withPeople(updateIssue),
    spec: updateIssue,
    takes: [...THING, ...takes],
  });

const adds = change({
  act: comments.create,
  fill: withPeople(createComment),
  spec: createComment,
  takes: [...THING, "text"],
});

/**
 * Whether a new comment says that no customer reads it. On a service desk's request it goes through that
 * worker's own function, which asks for an approval: it is no click here.
 */
const isForColleagues = (given: Given) =>
  (textAt(given, "names", "seenBy") ?? CUSTOMER) !== CUSTOMER;

/**
 * A move sets what this very transition demands and nothing beside it, asked of Jira now: the page fills in
 * no other field, and a move could set almost any. On a service desk's request it takes no comment, which
 * the customer would read, nor where Jira does not say what kind of project it is.
 */
const asOffered = (input: typeof transitionIssue.input.Type) =>
  Effect.gen(function* holdToOffer() {
    const { comment, fields = {}, key, to } = input;
    const at = yield* siteOf(input, { issue: key });
    if (comment !== undefined) {
      const request = Option.getOrUndefined(yield* looked(isRequest(at, key)));
      if (request !== false) {
        return yield* invalid(
          request === true
            ? "On a service desk's request a move takes no comment: the customer would read it."
            : "Jira does not say who reads a comment here, so a move takes none."
        );
      }
    }
    const takes = takenBy(
      yield* readable(offeredFor(at, key), "names.transition"),
      to
    );
    if (takes === undefined) {
      return yield* new ChangeRefused({
        code: "changed",
        said: "Jira does not offer this move any more. Read the issue again. Nothing was changed.",
      });
    }
    const set = [
      ...Object.keys(fields),
      ...(comment === undefined ? [] : ["comment"]),
    ];
    const stray = set.find((name) => !takes.includes(name));
    if (stray !== undefined) {
      return yield* invalid(
        `Jira does not ask for ${JSON.stringify(stray.slice(0, 40))} with this move, or the issue has it by now.`
      );
    }
    // Which fields, by Jira's own ids, never what they were set to.
    (yield* EvlogLogger).set({ change: { fields: set } });
  });

const CHANGES = {
  assignees: ofIssue("assignee_id", "unchanged_since"),
  comment: <E, R>(given: Given, steps: Steps<E, R>) =>
    isForColleagues(given)
      ? adds(given, steps)
      : Effect.fail(
          new ChangeRefused({
            code: "invalid",
            said: "This call does not say that no customer reads the comment. On a service desk's request it goes through jira-service-management::comments::create, with an approval. Nothing was sent.",
          })
        ),
  delete_comment: change({
    act: comments.delete,
    spec: deleteComment,
    takes: [...THING, "id"],
  }),
  edit: ofIssue("description", "summary", "unchanged_since"),
  edit_comment: change({
    act: comments.update,
    fill: withPeople(updateComment),
    spec: updateComment,
    takes: [...THING, "id", "text"],
  }),
  labels: ofIssue("add_labels", "remove_labels"),
  move: change({
    act: issues.move,
    fill: withPeople(transitionIssue),
    first: asOffered,
    spec: transitionIssue,
    takes: [...THING, "comment", "fields", "to"],
  }),
};

export const changeItemLive = implement(changeItem, (input) =>
  clicked(input, {
    change: settings.get.pipe(Effect.map(({ console_changes: may }) => may)),
    check: holdsSmall,
    clicks,
    isSmall,
    item: itemOf,
    // A site can be given by any name of it: only a host, as the page has it, stays.
    names: {
      id: /^\d{1,20}$/u,
      key: /^(?:[A-Za-z]\w*-)?\d+$/u,
      site: /^[\w-]+(?:\.[\w-]+)+$/u,
    },
    run: (given, steps) =>
      Effect.gen(function* runOne() {
        return yield* CHANGES[input.do](given, steps);
      }),
  })
);

/** For the page: what was changed from it, so that a change the person did not make is seen. */
export const listClicksLive = implement(listClicks, () =>
  clicks.list.pipe(
    Effect.mapError(
      () =>
        new ChangeRefused({
          code: "unavailable",
          said: "What was changed from the console could not be read just now.",
        })
    )
  )
);
