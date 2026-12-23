// Telling the person what only they can put right: once per change of a project, after a look that
// ran by itself. What was told is kept in state, so a restart tells nothing twice.
import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, saidOnce } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { notify } from "notify/contracts";

import type { ProjectApis, Report } from "./apis.contracts.ts";
import { apiName } from "./needed-apis.ts";
import { isPassing } from "./refusal.ts";

const SLOT = { key: "told", scope: "google-cloud" };
/** What was last told about each project, by its number. */
const Told = Schema.Record(Schema.String, Schema.String);
const decodeTold = Schema.decodeUnknownEffect(Schema.NullOr(Told));

type Project = typeof ProjectApis.Type;
type Message = typeof notify.input.Type;

const NO_ACCOUNT = "no_account";

const CONSOLE = "https://console.cloud.google.com";

/** Names as a sentence lists them. */
const list = new Intl.ListFormat("en", { type: "conjunction" });

const ownerWanted = (project: string): Message => ({
  body: `Our Google services need APIs switched on in Google Cloud project ${project}, and no connected account may do that. Connect the Google account that owns the project on Connections. The link shows who that is. If that account is connected already, switch on the Service Usage API in the project once: ${CONSOLE}/apis/library/serviceusage.googleapis.com?project=${project}`,
  link: `${CONSOLE}/iam-admin/iam?project=${project}`,
  title: "Connect the owner of your Google Cloud project",
});

const byHand = (project: string, apis: readonly string[]): Message => ({
  body: `Google would not switch on ${list.format(apis.map(apiName))} in Google Cloud project ${project}. Open the link to switch on what is missing.`,
  link: `${CONSOLE}/apis/enableflow?apiid=${apis.join(",")}&project=${project}`,
  title: "Switch on Google APIs by hand",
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

/** Tells the person what changed since they were last told. Its failures are said, never raised. */
export const tellPerson = Effect.fnUntraced(function* tellPerson(
  report: typeof Report.Type
) {
  const log = yield* EvlogLogger;
  const stored = yield* call(stateGet, SLOT).pipe(
    Effect.flatMap(decodeTold),
    saidOnce("reading what the person was told of Google APIs", { say: "kind" })
  );
  // Without knowing what was told, telling could be the second time: the next look tries again.
  if (Option.isNone(stored)) {
    return;
  }
  const told = new Map(Object.entries(stored.value ?? {}));
  let messages = 0;
  for (const row of report.projects) {
    const project = row.project_number;
    const news = toTell(row);
    if (news === undefined) {
      // Everything is on: should it go wrong again, that is news.
      if (row.outcome !== "all_on" || !told.delete(project)) {
        continue;
      }
    } else {
      if (told.get(project) === news.as) {
        continue;
      }
      const sent = yield* call(notify, news.message).pipe(
        saidOnce(`telling the person about Google Cloud project ${project}`, {
          say: "kind",
        })
      );
      if (Option.isNone(sent)) {
        continue;
      }
      told.set(project, news.as);
      messages += 1;
    }
    yield* call(stateSet, { ...SLOT, value: Object.fromEntries(told) }).pipe(
      saidOnce("remembering what the person was told of Google APIs", {
        say: "kind",
      })
    );
  }
  log.set({ cloud: { apis: { told: messages } } });
});
