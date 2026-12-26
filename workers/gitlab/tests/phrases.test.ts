// What a call sets off, and whom it reaches, stands in every length of its line: each phrase is held to
// its facts in full words, in fewer, in the fewest small ones and in capitals. A phrase without facts here fails too.
import assert from "node:assert/strict";

import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import { followsMerge } from "../src/follows-merge.ts";
import * as follows from "../src/follows.ts";
import * as phrases from "../src/phrases.ts";
import * as said from "../src/said.ts";
import type { Phrase } from "../src/words.ts";

const isPhrase = (value: unknown): value is Phrase =>
  typeof value === "object" &&
  value !== null &&
  "brief" in value &&
  "full" in value;

const CONFIDENTIAL = /confidential/iu;
const LETS_IN = /lets? others in/iu;
const SECRETS_READ = /CI\/CD variables|CI secrets/iu;
const DEPLOYS = /deploy/iu;
const PAID = /paid CI/iu;
const STOPS_OLDER = /stop (?:older pipelines|old CI|CI)/iu;
const SETS_OFF = /may go|may follow|may merge|merges by itself/iu;
const CANCELS = /cancel|or stop/iu;
const FOLLOWERS = /tells followers/iu;
const CLUSTER = /cluster resources/iu;

/** Every phrase that never changes, by its name or its full words, with what it has to say. */
const FACTS = {
  ARCHIVES: [
    /website/iu,
    /domains/iu,
    /forks?/iu,
    /tell/iu,
    /for good/iu,
    /schedules/iu,
    /mirrors/iu,
  ],
  GROUP_OPENS: [/group/iu, /can open it/iu],
  MOVES_AGAIN: [/chang/iu, /schedules/iu, /mirrors/iu, /run/iu],
  NOT_BACK: [/website/iu, /domains/iu, /stays? gone/iu],
  CI_OFF: [/no pipeline/iu, /schedules/iu, /neither/iu],
  CI_ON: [/pushes/iu, /schedules/iu, /start pipelines/iu],
  GO_WITH_CODE: [
    /merge requests|MRS/iu,
    /CI/u,
    /with the code/iu,
    /packages/iu,
    /images/iu,
    /are not|stay/iu,
  ],
  JOB_LOGS: [/job logs/iu, /artifacts/iu, /before too/iu],
  PIPELINES_SHOW: [/old pipelines/iu, /looked up/iu],
  OUTSIDERS_READ: [/outsiders|outside/iu, /read/iu, /already/iu],
  SITE_MAY_BE_OPEN: [
    /open to (?:anybody|all)/iu,
    /if this GitLab has no access control/iu,
  ],
  ALL_MERGES: [/everybody|all/iu, /in it/iu],
  LOOSENS_MERGES: [/loosens/iu, /what a merge needs|merging/iu],
  CI_AGAIN: [/merges/iu, /start (?:pipelines|CI) again/iu],
  MERGES_BEHIND: [/behind/iu, /merge too/iu],
  SET_MERGES: [/set/iu, /may/iu, /follow|go through/iu],
  SKIPS_CI: [/merges/iu, /start no (?:pipeline|CI)/iu],
  NEEDS_REBASE: [/behind/iu, /rebase/iu],
  NO_PIPELINE_NO_MERGE: [/no pipeline/iu, /nothing can be merged|no merge/iu],
  BREAKS_BY_PATH: [
    /breaks/iu,
    /others/iu,
    /CI/u,
    /images/iu,
    /maybe/iu,
    /website/iu,
    /cloud/iu,
    /logins/iu,
  ],
  BREAKS_LINKS: [
    /breaks/iu,
    /others/iu,
    /CI/u,
    /images/iu,
    /maybe/iu,
    /website/iu,
  ],
  LED_ON: [
    /links/iu,
    /clones/iu,
    /(?:until|till) (?:another project takes|it is taken)/iu,
    /old/iu,
  ],
  GONE_LATER: [
    /30/u,
    /1 to 90|1-90/iu,
    /days/iu,
    /gone for good/iu,
    /(?:until|till) then/iu,
    /owners can (?:bring it back|undo)/iu,
  ],
  STOPS_NOW: [
    /at once|now/iu,
    /nobody can change|read-only/iu,
    /schedules/iu,
    /new (?:address|path)/iu,
    /CI/u,
    /others/iu,
    /images/iu,
    /break/iu,
  ],
  TELLS_MAINTAINERS: [/tells|mails/iu, /owners/iu, /maintainers/iu],
  TELLS_OWNERS: [/tells|mails/iu, /owners/iu],
  SAME_ADDRESS: [/address/iu, /stays|same/iu],
  READ_ONLY: [/nobody can/iu, /change/iu],
  ASK_AGAIN: [/can ask again/iu],
  FORCE: [/push/iu, /force push/iu],
  FREED: [/approval rules/iu, /skip|end/iu, /every branch|spread/iu],
  GETS_VARIABLES: [/pipelines|CI/iu, /gets?/iu, /protected/iu, /variables/iu],
  LOSES_VARIABLES: [/no longer|loses/iu, /protected/iu, /variables/iu],
  NO_FORCE: [/no force push/iu],
  OPENS: [
    /developers?/iu,
    /push, force push|push to it, force push/iu,
    /delete/iu,
  ],
  OPENS_DEFAULT: [/developers?/iu, /push.*force push/iu],
  OPENS_MOST: [
    /developers?/iu,
    /push.*force push/iu,
    /\ball\b.*delete/iu,
    /delete all but (?:the )?default/iu,
  ],
  SPREADS: [/approval rules/iu, /every branch|spread/iu],
  BY_LINK: [
    /link/iu,
    /gets in|lets anybody in/iu,
    /that address/iu,
    /role/iu,
    /end/iu,
    /resets|(?:in place|instead) of its own/iu,
  ],
  UNTOLD: [/not (?:tell|told)/iu],
  LINK_ENDS: [/link (?:.*stops|ends)/iu],
  DEVELOPER: [/code/iu, CONFIDENTIAL, /push/iu, /run(?:s)? (?:pipelines|CI)/iu],
  ENDS_THEIRS: [
    /ends/iu,
    /invitations they sent/iu,
    /on-call/iu,
    /escalation/iu,
  ],
  GROUP_MORE: [/group may/iu, /give .*more/iu],
  GUEST: [/issues/iu],
  MAILS_THEM: [/may mail them/iu],
  MAINTAINER: [LETS_IN, SECRETS_READ, /settings/iu, /push/iu],
  MAY_STAY: [/group may/iu, /let them in/iu],
  MOVES_END: [/moves? that date/iu],
  OWNER: [LETS_IN, SECRETS_READ, /make it public|publishes/iu, /delete/iu],
  PLANNER: [/code/iu, CONFIDENTIAL, /change|manage/iu],
  REPORTER: [/code/iu, CONFIDENTIAL],
  SEAT: [/may take a paid seat/iu],
  SECURITY_MANAGER: [/code/iu, CONFIDENTIAL, /manages?/iu, /security/iu],
  SHUT_OUT: [/as a member/iu, /no longer/iu],
  STAYS_OUT: [/as a member/iu, /stays? out/iu],
  STILL_INTERNAL: [/may still read it/iu, /internal/iu],
  STILL_PUBLIC: [/still read it/iu, /public/iu],
  "All who see its page see it, a group's on every project in it, and load its image":
    [/all who see its pages? see it/iu, /load its image/iu],
  ASKS_OWNERS: [/code owners/iu],
  CANCELS: [/cancels a? ?set merge/iu],
  DRAFTED: [/a draft then/iu, /cannot merge/iu],
  EXPANDED: [/expand/iu, /\$/u],
  FOLLOWS: [SETS_OFF],
  HALFWAY: [/halfway|halts/iu, DEPLOYS],
  "If in a merge train, it leaves: its pipeline there is cancelled, those behind it start new ones":
    [
      /merge train/iu,
      /pipeline (?:there is cancelled|stops)/iu,
      /those behind/iu,
    ],
  "If it runs, it and those it started are cancelled, a deploy halfway. It is gone for good with its jobs, logs and artifacts":
    [
      /those it started/iu,
      DEPLOYS,
      /gone for good/iu,
      /jobs/iu,
      /logs/iu,
      /artifacts/iu,
    ],
  "It is gone for good with its files; whatever installs it no longer finds it, or gets a public one of that name":
    [/gone for good/iu, /files/iu, /installs/iu, /public one/iu],
  "It is gone for good, for everyone. An open thread it began no longer holds up the merge":
    [/gone for good/iu, /thread/iu, /merge/iu],
  "Its stop jobs do NOT run, so what they would take down stays up. Cluster resources made for it may be deleted":
    [/(?:not run|no stop jobs)/iu, /stays? up/iu, CLUSTER],
  "Its stop jobs run. Cluster resources made for it may be deleted": [
    /stop jobs/iu,
    /runs?/iu,
    CLUSTER,
  ],
  KEPT: [/kept|keeps/iu, /\$/u],
  LOGGED: [/shown in (?:job )?logs/iu],
  LOST: [/from it close/iu, /lose (?:their )?target/iu, /environments|envs/iu],
  MADE: [/missing|new/iu],
  MAKES_DRAFTS: [/makes its mrs drafts/iu],
  MAY_REBASE: [/may rebase|rebase\?/iu],
  MAY_RUN: [DEPLOYS, PAID],
  MAY_SQUASH: [/may squash|squash\?/iu],
  MAY_START: [DEPLOYS, PAID, STOPS_OLDER],
  MERGES: [SETS_OFF],
  NOT_SQUASHED: [/not? squash/iu],
  NOT_TO_SQUASH: [/not|off/iu, /unless|\?/u],
  OPEN_TO_ALL: [/not confidential/iu],
  PROTECTED: [/only/iu, /protected branches/iu],
  PUSHES: [
    SETS_OFF,
    /or stop|cancel/iu,
    /approvals|unapprove/iu,
    DEPLOYS,
    PAID,
    STOPS_OLDER,
    /tells? .*mrs/iu,
  ],
  PUSHES_NEW: [SETS_OFF, DEPLOYS, PAID],
  READY: [/no (?:longer a )?draft/iu, /can merge/iu],
  REMINDS: [/mails/iu, /before/iu, /due/iu],
  REPLACED: [/replaces/iu, /for good/iu],
  RETARGETS: [/cancels|undoes/iu, /set merge/iu, /approvals/iu],
  "Rewrites its branch, cancels a set merge, maybe reviews": [
    /rewrites (?:its )?branch/iu,
    /cancels a? ?set merge/iu,
    /reviews/iu,
  ],
  "Runs no pipeline unless a policy forces one": [
    /no (?:pipeline|ci)/iu,
    /unless/iu,
    /force/iu,
  ],
  SECRETS: [/fork/iu, /secrets/iu],
  TARGETS_MRS: [/MRs/iu],
  SQUASHED: [/squash/iu, /unless|if allowed|\?/u],
  STOPS: [/stops/iu, /environments|envs/iu],
  TEMPLATE: [
    /adds/iu,
    /template/iu,
    /any/iu,
    /may tell people/iu,
    /commands/iu,
  ],
  THEN_DELETES: [/merg/iu, /deletes/iu],
  THEN_KEEPS: [/keeps/iu],
  TO_SQUASH: [/squash/iu, /unless|\?/u],
  "Tells followers": [FOLLOWERS],
  UNAPPROVES: [/removes/iu, /approvals/iu],
  UNPROTECTED: [/every branch/iu],
  UNUSED: [/next pipelines/iu, /without|none/iu, /another of that name/iu],
  USED: [/everyone|all/iu, /next pipelines use it/iu],
  "While active it starts pipelines by itself, as its owner": [
    /itself/iu,
    /as (?:its )?owner/iu,
  ],
} satisfies Readonly<Record<string, readonly RegExp[]>>;

/** The phrases modules export, by name, and those of the table's writes, by their full words. */
const NAMED = new Map(
  [follows, phrases, said].flatMap((module) =>
    Object.entries(module).filter(
      (one): one is [string, Phrase] =>
        // That a project is GitLab's is all it says, and a short line leaves it out.
        isPhrase(one[1]) && one[0] !== "GITLAB"
    )
  )
);
const known = new Set(NAMED.values());
const OF_TABLE = new Map(
  TABLE.flatMap(({ effect, forced }) => [effect, forced?.effect].flat())
    .filter(isPhrase)
    .filter((phrase) => !known.has(phrase))
    .map((phrase) => [phrase.full, phrase])
);
const ALL = new Map([...NAMED, ...OF_TABLE]);

test("every phrase has its facts here, and none is left over", () => {
  assert.deepEqual([...ALL.keys()].toSorted(), Object.keys(FACTS).toSorted());
});

const LENGTHS = {
  "in capitals": ({ brief }: Phrase) => brief,
  "in fewer words": ({ full, spare }: Phrase) => spare ?? full,
  "in full": ({ full }: Phrase) => full,
  "in the fewest small words": ({ full, small, spare }: Phrase) =>
    small ?? spare ?? full,
} as const;
const holds = (name: string, phrase: Phrase, facts: readonly RegExp[]) => {
  for (const [length, wordsOf] of Object.entries(LENGTHS)) {
    test(`${name}: ${length} it says all it has to`, () => {
      const words = wordsOf(phrase);
      for (const fact of facts) {
        assert.match(words, fact);
      }
    });
  }
};
for (const [name, phrase] of ALL) {
  holds(
    name,
    phrase,
    new Map<string, readonly RegExp[]>(Object.entries(FACTS)).get(name) ?? []
  );
}

const ENDS_IT = [
  /deletes|ends branch/iu,
  /retargets|move/iu,
  /cancel/iu,
  /may go|merge\/cancel others|merge mrs/iu,
  /issues/iu,
];
const KEEPS_IT = [/keeps/iu, /issues/iu, /others?/iu, CANCELS];
const RUNS_CI = [DEPLOYS, PAID, STOPS_OLDER];
const UP = ["production", "review/*", "staging"];
const ROOM = { names: 60, texts: true };
/** Those made for a call, each of one that has all of it. */
const MADE_FOR_A_CALL = {
  "a label in the place of another": [
    follows.replacesLabels(["workflow::done"]),
    [/may/iu, /take off|replace/iu, /"workflow::"/u],
  ],
  "a merge that deletes its branch": [
    followsMerge({ remove_source_branch: true }, 8, ROOM),
    [...ENDS_IT, ...RUNS_CI, /environments|envs/iu],
  ],
  "a merge that keeps its branch": [
    followsMerge({ remove_source_branch: false }, 8, ROOM),
    [...KEEPS_IT, ...RUNS_CI, /environments|envs/iu],
  ],
  "a merge where environments are up": [
    followsMerge({ deploys_to: UP, remove_source_branch: true }, 8, ROOM),
    [
      ...ENDS_IT,
      ...RUNS_CI,
      /deploy to "production" or others,/iu,
      /environments|envs/iu,
    ],
  ],
  "a merge where one is up": [
    followsMerge(
      { deploys_to: ["production"], remove_source_branch: false },
      8,
      ROOM
    ),
    [...KEEPS_IT, ...RUNS_CI, /deploy to "production" or others,/iu],
  ],
  "a merge where none is up": [
    followsMerge({ deploys_to: [], remove_source_branch: true }, 8, ROOM),
    [...ENDS_IT, ...RUNS_CI, /^(?!.*env).*$/iu],
  ],
  "a merge without room for the name": [
    followsMerge({ deploys_to: UP, remove_source_branch: true }, 8, {
      ...ROOM,
      texts: false,
    }),
    [...ENDS_IT, ...RUNS_CI, /^(?!.*production).*$/iu],
  ],
  "a merge set for later, whatever holds now": [
    followsMerge(
      {
        ci_off: true,
        deploys_to: [],
        is_later: true,
        remove_source_branch: true,
      },
      8,
      ROOM
    ),
    [...ENDS_IT, ...RUNS_CI, /environments|envs/iu],
  ],
  "a merge where CI/CD is off": [
    followsMerge({ ci_off: true, remove_source_branch: false }, 8, ROOM),
    [...KEEPS_IT, DEPLOYS, /^(?!.*(?:CI|env|ENV)).*$/u],
  ],
  "a long text": [
    said.closes("Merging", `Closes #4 ${"x ".repeat(6000)}`),
    [/may close #4/iu, /maybe more/iu],
  ],
  "a long text that names nobody at first": [
    said.tells("x ".repeat(6000)),
    [/may tell people/iu],
  ],
  "issues a text closes": [
    said.closes("Merging", "Closes #4, #5"),
    [/may close #4, #5/iu],
  ],
  "one of several people": [
    follows.keepsFirst(["ada", "grace"]),
    [/free/iu, /keeps/iu, /first/iu],
  ],
  "one of two labels": [
    follows.keepsOneLabel(["a::b", "a::c"]),
    [/paid plan/iu, /one "a::" label/iu],
  ],
  "who can read a confidential issue": [
    follows.letsRead(["ada"], undefined),
    [/can read it/iu],
  ],
  "whom a change tells": [
    said.told(
      follows.who("followers", {
        changes: true,
        labels: ["bug"],
        people: ["ada"],
      }),
      "cc @grace"
    ),
    [
      /tells/iu,
      /@grace/u,
      /followers/iu,
      /label'?s?'? followers|label's/iu,
      /before|former/iu,
    ],
  ],
  "whom something new tells": [
    said.told(follows.who("watchers")),
    [/tells watchers/iu],
  ],
} satisfies Readonly<
  Record<string, readonly [Phrase | false | undefined, readonly RegExp[]]>
>;
for (const [name, [phrase, facts]] of Object.entries(MADE_FOR_A_CALL)) {
  assert.ok(isPhrase(phrase), name);
  holds(name, phrase, facts);
}

test("one MAY stands for those after it in capitals, and only there", () => {
  const all = [said.FOLLOWS, said.MAY_START, follows.ASKS_OWNERS] as const;
  assert.equal(
    said.ending(({ brief }) => brief, ...all),
    ". MAY MERGE, DEPLOY, PAID CI, STOP CI, ASK CODE OWNERS"
  );
  assert.equal(
    said.ending(({ full }) => full, ...all),
    ". A set merge may follow. May deploy, use paid CI, stop older pipelines. May ask Code Owners for a review"
  );
});
