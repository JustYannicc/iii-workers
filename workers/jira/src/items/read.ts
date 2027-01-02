import { ServiceRefused, given } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import type { Result } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { keeping, offered, problemOf, refreshAfter, stamp } from "item-pages";
import type { Asked as Asking, Got } from "item-pages";
// One issue whole. The issue itself comes first, under whatever key it has now, then what comes beside it,
// side by side: only the issue has to come, and any other part that fails is named. The comments are kept
// by themselves, so that an earlier part of them is one request and not all of them.
import type { Problem } from "item-pages/format";
import { ItemsFailed } from "item-pages/format";

import { readItem } from "../contracts/items-read.ts";
import { CUSTOMER_READS } from "../names/issues.ts";
import { service } from "../service.ts";
import { settings } from "../settings.ts";
import { API } from "../site.ts";
import type { siteOf } from "../site.ts";
import { asked, at } from "./accounts.ts";
import type { Source } from "./accounts.ts";
import { throughClick } from "./actions.ts";
import { addressIn, idOf, notAnId } from "./address.ts";
import type { Address } from "./address.ts";
import { canDo, mayIn, PERMISSIONS } from "./can.ts";
import type { Permission } from "./can.ts";
import { movesIn, offeredFor } from "./moves.ts";
import { showing } from "./open.ts";
import { asPage } from "./problems.ts";
import type { Readers } from "./readers.ts";
import { isDone, issueIn, ROW_FIELDS, rowOf } from "./rows.ts";
import { adf, countIn, talkIn, talkOf } from "./talk.ts";
import type { Room, Said } from "./talk.ts";
import { pullsIn, TieFields, tiesIn, WebLinks } from "./ties.ts";

type At = Effect.Success<ReturnType<typeof siteOf>>;
type Whole = Omit<
  typeof readItem.output.Type,
  "earlier" | "late" | "read_at" | "refresh_after_ms" | "talk"
>;

/** How old an open issue may be. */
const AGE = 25_000;
const REFRESH = 60_000;
const DONE = 15 * 60_000;
/** How old it may be for an earlier part of its comments. */
const ROOM_AGE = 300_000;
const DAY = 24 * 60 * 60_000;
/** How long what comes beside the issue may take: the issue itself is there by then. */
const PART_WITHIN = 8000;

/** Without `room` it is not known what may be done, and nothing is offered. */
const issues = keeping<{
  readonly room: Room | undefined;
  readonly whole: Whole;
}>();
const talks = keeping<Said>();
const kinds = keeping<string | undefined>();

const left = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

/** What the row does not have; `updated` once more, as Jira writes it. */
const Detail = Schema.Struct({
  editmeta: left(
    Schema.Struct({ fields: left(Schema.Record(Schema.String, Schema.Json)) })
  ),
  fields: Schema.Struct({
    ...TieFields,
    description: Schema.optionalKey(Schema.Json),
    project: left(
      Schema.Struct({ id: Schema.String, projectTypeKey: left(Schema.String) })
    ),
    summary: left(Schema.String),
    updated: Schema.String,
  }),
  id: Schema.String,
});
const FIELDS = [
  ...ROW_FIELDS,
  ...Object.keys(TieFields),
  "description",
  "project",
];

/** Who reads what is written there, by the kind of the project. */
const known = (kind: string | undefined): Asked => ({
  problems: [],
  readers: { hasFailed: false, isRequest: CUSTOMER_READS.get(kind ?? "") },
});
interface Asked {
  readonly problems: readonly Problem[];
  readonly readers: Readers;
}

/**
 * Whether an issue is a service desk's request. Jira says the kind of a project with it, or by itself. When
 * that look fails it is said, and not taken for a kind nobody knows.
 */
const readersIn = (
  who: Source,
  site: At,
  { project }: (typeof Detail.Type)["fields"]
) =>
  Effect.gen(function* findKind() {
    const told = project?.projectTypeKey ?? undefined;
    if (project === undefined || project === null || told !== undefined) {
      return known(told);
    }
    return yield* kinds(
      who,
      project.id,
      { age: DAY, isFixed: true },
      site
        .send({
          method: "GET",
          params: { project: project.id },
          path: `${API}/project/{project}`,
        })
        .pipe(
          service.as(Schema.Struct({ projectTypeKey: left(Schema.String) })),
          Effect.map(({ projectTypeKey }) => projectTypeKey ?? undefined),
          asPage(who, { what: "the issue's project", within: PART_WITHIN })
        )
    ).pipe(
      Effect.match({
        onFailure: (failure) => ({
          problems: [problemOf(failure)],
          readers: { hasFailed: true, isRequest: undefined },
        }),
        onSuccess: ({ value }) => known(value),
      })
    );
  });

/** What the account may do with the issue; without it nothing is offered, and the page says why. */
const mayOf = (who: Source, site: At, id: string) =>
  site
    .send({
      method: "GET",
      path: `${API}/mypermissions`,
      query: { issueId: id, permissions: PERMISSIONS.join(",") },
    })
    .pipe(
      service.as(
        Schema.Struct({
          permissions: Schema.Record(Schema.String, Schema.Json),
        })
      ),
      asPage(who, {
        what: `what ${who.account} may do with it`,
        within: PART_WITHIN,
      }),
      Effect.match({
        onFailure: (failure) => ({
          may: undefined,
          problems: [problemOf(failure)],
        }),
        onSuccess: ({ permissions }) => ({
          may: mayIn(permissions),
          problems: [],
        }),
      })
    );

/** A part that is worth going on without. */
const part = <A, E extends Error, R>(
  who: Source,
  name: string,
  read: Effect.Effect<A, E, R>
) =>
  read.pipe(
    asPage(who, { what: name, within: PART_WITHIN }),
    Effect.match({
      onFailure: () => ({ unread: [name], value: undefined }),
      onSuccess: (value) => ({ unread: [], value }),
    })
  );

const hasNoLinks = (failure: Error) =>
  failure instanceof ServiceRefused &&
  (failure.status === 403 || failure.status === 404);

const roomOf = (
  who: Source,
  may: ReadonlySet<Permission>,
  readers: Readers,
  thing: Room["thing"],
  title: string
): Room => ({
  deletes: {
    all: may.has("DELETE_ALL_COMMENTS"),
    own: may.has("DELETE_OWN_COMMENTS"),
  },
  edits: {
    all: may.has("EDIT_ALL_COMMENTS"),
    own: may.has("EDIT_OWN_COMMENTS"),
  },
  me: who.me,
  readers,
  thing,
  title,
});

const wholeOf = (who: Source, { key }: Address) =>
  Effect.gen(function* readIssue() {
    const site = yield* at(who);
    const raw = yield* site.send({
      method: "GET",
      ...site.issue(key),
      query: { expand: "editmeta", fields: FIELDS.join(",") },
    });
    const detail = yield* Effect.succeed(raw).pipe(service.as(Detail));
    const row = issueIn(raw);
    if (row === undefined) {
      return yield* new ItemsFailed({
        account: who.account,
        code: "unavailable",
        said: "The issue could not be read as Jira gave it.",
        source: who.source,
      });
    }
    const { fields, id } = detail;
    const title = fields.summary ?? "";
    // By its number: under its old key Jira may find a moved issue here and not there.
    const [{ problems: unasked, readers }, { may, problems }, links, moves] =
      yield* Effect.all(
        [
          readersIn(who, site, fields),
          mayOf(who, site, id),
          part(
            who,
            "ties",
            site
              .send({
                method: "GET",
                params: { issue: id },
                path: `${API}/issue/{issue}/remotelink`,
              })
              .pipe(
                service.as(WebLinks),
                // The site has links between issues turned off, or shows them to others: there are none here.
                Effect.catchIf(hasNoLinks, () => Effect.succeed([]))
              )
          ),
          part(who, "moves", offeredFor(site, id)),
        ],
        { concurrency: "unbounded" }
      );

    const item = rowOf(who, row);
    const thing = { account: who.account, key: row.key, site: who.host };
    const whole: Whole = {
      body: adf(fields.description),
      can:
        may === undefined
          ? []
          : canDo({
              description: fields.description,
              editable: new Set(Object.keys(detail.editmeta?.fields ?? {})),
              isAssigned: (row.fields.assignee ?? null) !== null,
              isDone: isDone(row.fields.status),
              may,
              moves:
                moves.value === undefined
                  ? []
                  : movesIn(moves.value, { readers, title }),
              readers,
              thing,
              title,
              updated: fields.updated,
            }),
      item,
      problems: [...problems, ...unasked],
      ties: [...tiesIn(who.host, fields), ...pullsIn(links.value ?? [])],
      unread: [...links.unread, ...moves.unread],
    };
    return {
      room:
        may === undefined ? undefined : roomOf(who, may, readers, thing, title),
      whole,
    };
  });

interface Asks extends Pick<Asking, "fresh" | "isList"> {
  readonly within: number;
}

const issueOnce = (
  who: Source,
  address: Address,
  { within, ...asks }: Asks & { readonly age: number }
) =>
  issues(
    who,
    idOf(address),
    asks,
    wholeOf(who, address).pipe(asPage(who, { what: address.key, within }))
  );

const talkOnce = (
  who: Source,
  address: Address,
  before: number | undefined,
  { within, ...asks }: Asks
) =>
  talks(
    who,
    JSON.stringify([idOf(address), before]),
    { age: AGE, ...asks },
    talkOf(who, address.key, before).pipe(
      asPage(who, { what: `the comments of ${address.key}`, within })
    )
  );

/** The comments as the page gets them, or that they are missing. */
const talkPart = (
  room: Room | undefined,
  said: Result.Result<Got<Said>, ItemsFailed>
) => {
  if (said._tag === "Failure") {
    return { late: undefined, talk: [], unread: ["comments"] };
  }
  const { late, value } = said.success;
  return {
    ...(value.older > 0 && { earlier: String(value.older) }),
    late,
    talk: talkIn(value.comments, room),
    unread: value.isPartial ? ["comments"] : [],
  };
};

export const readItemLive = implement(
  readItem,
  ({ account, before, fresh, id }) =>
    Effect.gen(function* readOne() {
      const address = addressIn(id);
      if (address === undefined) {
        return yield* notAnId;
      }
      const older = before === undefined ? undefined : countIn(before);
      if (older instanceof ItemsFailed) {
        return yield* older;
      }
      // One more look at what is open already stops before the limit is used up, as a list does.
      const read = (isList: boolean) =>
        asked(address, account, (who, ends) =>
          Effect.gen(function* readWhole() {
            const within = ends - (yield* Clock.currentTimeMillis);
            const [{ at: time, late: itemLate, value }, said] =
              yield* Effect.all(
                [
                  issueOnce(who, address, {
                    // Whoever goes back in the comments has the issue in front of them.
                    age: older === undefined ? AGE : ROOM_AGE,
                    fresh,
                    isList,
                    within,
                  }),
                  Effect.result(
                    talkOnce(who, address, older, { fresh, isList, within })
                  ),
                ],
                { concurrency: 2 }
              );
            const { room, whole } = value;
            const { late: talkLate, unread, ...talk } = talkPart(room, said);
            const late = itemLate ?? talkLate;
            const missing = [...whole.unread, ...unread];
            const log = yield* EvlogLogger;
            log.set({
              jira: {
                comments: talk.talk.length,
                late: late !== undefined,
                unread: missing.join(","),
              },
            });
            // An older answer is asked for again once Jira may answer, also about one that is done.
            const isDoneNow =
              late === undefined && whole.item.state.category === "closed";
            const wait = isDoneNow ? DONE : REFRESH;
            const answer = {
              ...whole,
              ...talk,
              ...given({ late }),
              read_at: stamp(time),
              refresh_after_ms: yield* refreshAfter([who], wait, isList),
              unread: missing,
            };
            const { console_changes: may } = yield* settings.get;
            return offered(answer, throughClick(answer.item.state.name, may));
          })
        );
      // An earlier part of the comments is not what a page has open.
      return yield* older === undefined
        ? showing({ ...given({ account, fresh }), id }, read)
        : read(false);
    })
);
