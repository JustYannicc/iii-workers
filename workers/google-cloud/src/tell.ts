// Telling the person what only they can put right: once per change of a project, after a look that
// ran by itself. What was told is kept in state, so a restart tells nothing twice.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, saidOnce } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { notify, withdraw } from "notify/contracts";

import type { ProjectApis, Report } from "./apis.contracts.ts";
import { apiName } from "./needed-apis.ts";
import { isPassing } from "./refusal.ts";

const SLOT = { key: "told", scope: "google-cloud" };
/** What was last told about each project, by its number. */
const Told = Schema.Record(Schema.String, Schema.String);
const decodeTold = Schema.decodeUnknownEffect(Schema.NullOr(Told));

const NOTICES = { key: "notices", scope: "google-cloud" };
/** The notice about each project that something is wrong with, and what it is about. */
const Notices = Schema.Record(
  Schema.String,
  Schema.Struct({ as: Schema.String, id: Schema.String })
);
type Notice = (typeof Notices.Type)[string];
const decodeNotices = Schema.decodeUnknownEffect(Schema.NullOr(Notices));

type Project = typeof ProjectApis.Type;
type Message = typeof notify.input.Type;

const NO_ACCOUNT = "no_account";

const CONSOLE = "https://console.cloud.google.com";

/** Names as a sentence lists them. */
const list = new Intl.ListFormat("en", { type: "conjunction" });

const ownerWanted = (project: string): Message => ({
  actions: [
    {
      label: "Switch on the Service Usage API",
      link: `${CONSOLE}/apis/library/serviceusage.googleapis.com?project=${project}`,
    },
  ],
  body: "Our Google services need the Google account that owns your Google Cloud project. Open Inbox in iii to see what to do.",
  details: `Our Google services need APIs switched on in Google Cloud project ${project}, and no connected account may do that. Connect the Google account that owns the project on Connections. The link shows who that is. If that account is connected already, switch on the Service Usage API in the project once.`,
  link: `${CONSOLE}/iam-admin/iam?project=${project}`,
  title: "Google Cloud needs you",
});

const byHand = (project: string, apis: readonly string[]): Message => ({
  body: "Google did not switch on something our Google services need. Open Inbox in iii to switch it on.",
  details: `Google would not switch on ${list.format(apis.map(apiName))} in Google Cloud project ${project}. Open the link to switch on what is missing.`,
  link: `${CONSOLE}/apis/enableflow?apiid=${apis.join(",")}&project=${project}`,
  title: "Google Cloud needs you",
});

/** What a project's state is told as, and with which words; undefined when there is nothing to tell. */
const toTell = (
  row: Project
): { readonly as: string; readonly message: Message } | undefined => {
  const { accounts, outcome, project_number: project, refused } = row;
  if (outcome === "no_account") {
    // Without an account that has Google Cloud on, the person has not begun, and nothing is wrong.
    // One that has to sign in again may be the owner: Google can end a work account's sign-in every
    // day, and Connections says so, so the owner is asked for only once Google refused them all.
    return accounts.length > 0 &&
      accounts.every(({ result }) => result === "not_allowed")
      ? { as: NO_ACCOUNT, message: ownerWanted(project) }
      : undefined;
  }
  if (outcome !== "incomplete") {
    return undefined;
  }
  // A spent quota or no answer passes by itself: the next look asks again.
  const apis = refused
    .filter((each) => !isPassing(each))
    .map(({ api }) => api)
    .toSorted((a, b) => a.localeCompare(b));
  return apis.length === 0
    ? undefined
    : { as: apis.join(","), message: byHand(project, apis) };
};

const remembering = saidOnce(
  "remembering what the person was told of Google APIs",
  { say: "kind" }
);

/** Tells the person. What notify still tries, gave up on or is not sure of is shown in iii: it is not sent again. */
const send = (project: string, message: Message, id: string) =>
  call(notify, { ...message, deliveryId: id }).pipe(
    Effect.asVoid,
    // Swallowed on purpose: notify has it and shows in iii what became of it.
    Effect.catchTag(
      ["DeliveryPending", "DeliveryExpired", "DeliveryUnknown"],
      () => Effect.void
    ),
    saidOnce(`telling the person about Google Cloud project ${project}`, {
      say: "kind",
    })
  );

/** Its notice is about something that is no longer so. */
const takeBack = (project: string, { id }: Notice) =>
  call(withdraw, { deliveryId: id }, { timeout: "10 seconds" }).pipe(
    saidOnce(`taking back the notice about Google Cloud project ${project}`, {
      say: "kind",
    })
  );

/** Tells the person what changed since they were last told. Its failures are said, never raised. */
export const tellPerson = Effect.fnUntraced(function* tellPerson(
  report: typeof Report.Type
) {
  const log = yield* EvlogLogger;
  const stored = yield* Effect.all([
    call(stateGet, SLOT).pipe(Effect.flatMap(decodeTold)),
    call(stateGet, NOTICES).pipe(Effect.flatMap(decodeNotices)),
  ]).pipe(
    saidOnce("reading what the person was told of Google APIs", { say: "kind" })
  );
  // Without knowing what was told, telling could be the second time: the next look tries again.
  if (Option.isNone(stored)) {
    return;
  }
  const [toldBefore, noticesBefore] = stored.value;
  const told = new Map(Object.entries(toldBefore ?? {}));
  const notices = new Map(Object.entries(noticesBefore ?? {}));
  const keepNotices = Effect.suspend(() =>
    call(stateSet, { ...NOTICES, value: Object.fromEntries(notices) })
  ).pipe(remembering);
  let messages = 0;
  for (const row of report.projects) {
    const project = row.project_number;
    const news = toTell(row);
    const standing = notices.get(project);
    const isOver =
      news === undefined ? row.outcome === "all_on" : standing?.as !== news.as;
    if (standing !== undefined && isOver) {
      if (Option.isNone(yield* takeBack(project, standing))) {
        continue;
      }
      if (news !== undefined && told.delete(project)) {
        // Something else is wrong now. Should the earlier trouble come back, that is news.
        yield* call(stateSet, {
          ...SLOT,
          value: Object.fromEntries(told),
        }).pipe(remembering);
      }
      notices.delete(project);
      yield* keepNotices;
    }
    if (news === undefined) {
      // Everything is on: should it go wrong again, that is news.
      if (row.outcome !== "all_on" || !told.delete(project)) {
        continue;
      }
    } else {
      if (told.get(project) === news.as) {
        continue;
      }
      const notice = notices.get(project) ?? { as: news.as, id: randomUUID() };
      // Written down first, so that a try again is the same notice and never a second one.
      notices.set(project, notice);
      if (Option.isNone(yield* keepNotices)) {
        continue;
      }
      if (Option.isNone(yield* send(project, news.message, notice.id))) {
        continue;
      }
      told.set(project, news.as);
      messages += 1;
    }
    yield* call(stateSet, {
      ...SLOT,
      value: Object.fromEntries(told),
    }).pipe(remembering);
  }
  log.set({ cloud: { apis: { told: messages } } });
});
