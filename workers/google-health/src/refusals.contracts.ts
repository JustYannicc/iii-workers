// What a person sees or does in the Google Health app that this worker does not offer, each as a
// function that refuses with the health layer's NotOffered: what, why, and the route that reaches
// it. Most the API does not offer: checked against the discovery documents of v4 and v4beta in
// discovery/ (revision 20261210), no data type, method or scope reaches them. Three the API offers
// and this worker has not run against a real account (`unverified`), so they refuse: deleting
// points, which cannot be undone, editing one, and changing settings. Being told of changes needs a
// public HTTPS endpoint the engine does not have. Every one has a route, so every one is
// NotOffered, never NotPossible. None sends anything; an agent learns the route from the refusal.
//
// Each is declared as what it would be if it acted (`effect`): a read is readOnly and open to
// agents; a write to the person's own record is `onBehalf: "nobody_else"`; a send in the person's
// name is `onBehalf: "sends"` and a deletion `onBehalf: "deletes_for_good"`, each with its
// NeedsPersonApproval failure and its describe line. All but the reads say why they refuse
// (`refuses`), are served by person-approval's `refusing` and are left out of
// iii-permissions.yaml.
import { Schema } from "effect";
import { writes } from "google-suite";
import { NotOffered } from "health/backend";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { service } from "./service.ts";

const { account } = service;

/** Why a function refuses and where the person goes instead. */
export interface Refusal {
  readonly id: string;
  /** What a person calls it. */
  readonly title: string;
  /** What a person does in the app, for the description. */
  readonly does: string;
  /** What the person can do, lower-case as it reads mid-sentence. */
  readonly capability: string;
  readonly reason: string;
  /** The route, as it reads after "It needs". */
  readonly route: string;
  /** What it would do if it acted: read, write the person's own record, delete for good, or send. */
  readonly effect: "read" | "write" | "deletion" | "send";
  /** The API offers it, but this worker has not run it against Google's service. */
  readonly unverified?: true;
  /** How the API offers it, when it does but not to this worker. */
  readonly offered?: string;
}

const APP = "the Google Health app";

/** Every refusal, by the function's id. */
export const REFUSALS = {
  account: {
    title: "Delete the account (not offered)",
    capability: "deleting all of a person's data or their account",
    does: "Deleting all of the person's data, or their Google Health account.",
    effect: "deletion",
    id: "google-health::account::delete",
    reason:
      "The Google Health API has no method that deletes all of a person's data or their account; its batchDelete takes points by id.",
    route: `${APP}'s account settings`,
  },
  cardioLoad: {
    title: "Show cardio load (not offered)",
    capability: "cardio load and target load",
    does: "The cardio load and target load the app shows from heart-rate zones.",
    effect: "read",
    id: "google-health::cardio-load::get",
    reason:
      "The Google Health API has no data type for cardio load or target load.",
    route: `${APP} to look at them; google-health::daily::roll-up of time-in-heart-rate-zone has the minutes in each zone they are built from`,
  },
  challenges: {
    title: "List challenges (not offered)",
    capability: "challenges and adventures",
    does: "Challenges and adventures: seeing, starting and joining them, alone or with friends.",
    effect: "read",
    id: "google-health::challenges::list",
    reason:
      "The Google Health API has no data type or method for challenges or adventures.",
    route: APP,
  },
  changes: {
    title: "Hear of new data at once (not offered)",
    capability: "being told when the person's data changes",
    does: "Being told the moment the person's Google Health data changes.",
    effect: "write",
    id: "google-health::changes::watch",
    offered:
      "The API offers it only to a public HTTPS endpoint the Google Cloud project verifies, which the engine does not have",
    reason:
      "The Google Health API notifies a subscriber of data changes (projects.subscribers) only at a public HTTPS endpoint the Google Cloud project verifies, with the project's own credentials; the engine has no such endpoint, and this worker does not use it.",
    route:
      "the health layer: after each health::sync, health::changes::list lists what changed and health::on-changed tells the workers that observe it",
  },
  coaching: {
    title: "Show coaching (not offered)",
    capability: "Premium programs, guided workouts, the coach and badges",
    does: "Premium programs, guided workouts, the coach and badges.",
    effect: "read",
    id: "google-health::coaching::get",
    reason:
      "The Google Health API has nothing of Premium programs, guided workouts, the coach or badges.",
    route: APP,
  },
  community: {
    title: "Post to the community (not offered)",
    capability: "posting in the community",
    does: "Posting in the community's groups, which sends to other people in the person's name.",
    effect: "send",
    id: "google-health::community::post",
    reason:
      "The Google Health API sends nothing to other people: it has no method for the community.",
    route: APP,
  },
  deletePoints: {
    title: "Delete a measurement (not offered)",
    capability: "deleting a logged point",
    does: "Deleting a weigh-in, a workout, a night, a food or drink, a period, a test, a mood, symptoms or a session.",
    effect: "deletion",
    id: "google-health::data-points::delete",
    reason:
      "This worker has not run Google Health's batchDelete against a real account. A delete cannot be undone, and whether a write-only scope reaches only the points this app wrote, or also those other devices recorded, is not established.",
    route: `${APP}, where the person deletes the record`,
    unverified: true,
  },
  devices: {
    title: "Change a device (not offered)",
    capability: "changing a device's settings",
    does: "Setting a device's alarms, clock face, notifications or firmware.",
    effect: "write",
    id: "google-health::devices::set",
    reason:
      "The Google Health API lists paired devices but changes none of their settings.",
    route: `${APP}, on the device's page`,
  },
  food: {
    title: "List food (not offered)",
    capability: "reading what was eaten and drunk",
    does: "Seeing the food and water logged in the app.",
    effect: "read",
    id: "google-health::food::list",
    reason:
      "The Google Health API has no scope that reads nutrition: nutrition.writeonly is the only one, and it reads only what this app logged (google-health::data-points::list of nutrition-log or hydration-log through google-health-nutrition).",
    route: APP,
  },
  editPoint: {
    title: "Change a measurement (not offered)",
    capability: "editing a logged point",
    does: "Editing a weigh-in, a workout, a night or another point the person logged.",
    effect: "write",
    id: "google-health::data-points::edit",
    reason:
      "This worker has not run Google Health's dataPoints.patch against a real account. It replaces the whole point, so a field left out is erased.",
    route: `${APP}, where the person edits the record`,
    unverified: true,
  },
  export: {
    title: "Export all data (not offered)",
    capability: "exporting all of a person's data",
    does: "Exporting all of the person's data as one archive.",
    effect: "write",
    id: "google-health::export::start",
    reason:
      "The Google Health API reads data by type and day; it has no method that exports the whole account.",
    route: `${APP}'s export of all data; google-health::data-points::list reads each type day by day`,
  },
  friends: {
    title: "List friends (not offered)",
    capability: "friends and the leaderboard",
    does: "Seeing friends and the leaderboard of their steps.",
    effect: "read",
    id: "google-health::friends::list",
    reason:
      "The Google Health API reads one person's own data: it has nothing of their friends or a leaderboard, which are other people's data.",
    route: APP,
  },
  friendsSend: {
    title: "Cheer a friend (not offered)",
    capability: "cheering, messaging or inviting a friend",
    does: "Cheering, messaging or inviting a friend, which sends to other people in the person's name.",
    effect: "send",
    id: "google-health::friends::send",
    reason:
      "The Google Health API sends nothing to other people: it has no method for friends.",
    route: APP,
  },
  goals: {
    title: "Set a goal (not offered)",
    capability: "daily goals",
    does: "Setting daily goals: steps, sleep, active zone minutes, weight.",
    effect: "write",
    id: "google-health::goals::set",
    reason:
      "The Google Health API has no goals: neither the person's settings nor their profile hold them.",
    route: APP,
  },
  readiness: {
    title: "Show readiness (not offered)",
    capability: "the Daily Readiness score",
    does: "The Daily Readiness score.",
    effect: "read",
    id: "google-health::readiness::get",
    reason:
      "The Google Health API has no data type for the Daily Readiness score.",
    route: `${APP} to look at it; the HRV, resting heart rate and sleep it weighs are in google-health::data-points::list and the health layer`,
  },
  settings: {
    title: "Change settings (not offered)",
    capability: "changing units and stride lengths",
    does: "Changing the units the app shows and the stride lengths it counts distance with.",
    effect: "write",
    id: "google-health::settings::set",
    reason:
      "This worker has not run Google Health's settings and profile updates against a real account. They are two PATCH methods, so one call changing both could land the first and fail the second.",
    route: `${APP}'s settings`,
    unverified: true,
  },
  sharing: {
    title: "Change sharing (not offered)",
    capability: "sharing data with family or others",
    does: "Sharing the person's data with family members or others.",
    effect: "send",
    id: "google-health::sharing::set",
    reason:
      "The Google Health API has no method that shares a person's data with someone else.",
    route: `${APP}'s sharing settings`,
  },
  sleepProfile: {
    title: "Show the sleep profile (not offered)",
    capability: "the sleep profile",
    does: "The sleep profile: the sleeper type and the month's sleep patterns behind it.",
    effect: "read",
    id: "google-health::sleep-profile::get",
    reason:
      "The Google Health API has no data type for the sleep profile; nights come with their stages and minutes.",
    route: `${APP} to look at it; health::sleep::stats derives regularity from the nights`,
  },
  sleepScore: {
    title: "Show the sleep score (not offered)",
    capability: "the sleep score",
    does: "The sleep score.",
    effect: "read",
    id: "google-health::sleep-score::get",
    reason:
      "The Google Health API has no sleep score: a night comes with its stages and minutes, not the score the app shows.",
    route: `${APP} to look at it; health::sleep::stats derives debt and regularity from the nights`,
  },
  snore: {
    title: "Show snoring (not offered)",
    capability: "snore and noise detection",
    does: "Snore and noise detection during the night.",
    effect: "read",
    id: "google-health::snore::get",
    reason:
      "The Google Health API has no data type for snoring or noise during sleep.",
    route: `${APP} to look at it`,
  },
  stress: {
    title: "Show the stress score (not offered)",
    capability: "the stress management score, Body Response and EDA scans",
    does: "The stress management score and Body Response notifications.",
    effect: "read",
    id: "google-health::stress-score::get",
    reason:
      "The Google Health API has no data type for the stress management score, Body Response or EDA scans.",
    route: `${APP} to look at them`,
  },
  timeZone: {
    title: "Change the time zone (not offered)",
    capability: "changing the time zone, the language or automatic stride",
    does: "Changing the time zone, the language or automatic stride length.",
    effect: "write",
    id: "google-health::time-zone::set",
    reason:
      "The Google Health API's settings and profile say updates to the time zone, the UTC offset, the language and automatic stride are not supported; units and stride lengths are, and google-health::settings::set refuses them: this worker has not run it against a real account.",
    route: `${APP}'s settings`,
  },
} as const satisfies Record<string, Refusal>;

const describe = (refusal: Refusal) =>
  `${refusal.does} ${refusal.offered ?? (refusal.unverified === true ? "The API offers it, and this worker has not run it against a real account, so it refuses" : "Not offered by the API")}: always fails with NotOffered, saying why and the route that reaches it.`;

const contractOf = (refusal: Refusal) => ({
  id: refusal.id,
  title: refusal.title,
  input: Schema.Struct({ account }),
  output: Schema.Struct({}),
});

/** The same for a write, which takes no other field. */
const writeOf = (refusal: Refusal) => ({
  ...writes,
  ...contractOf(refusal),
  input: takesOnly(Schema.Struct({ account })),
});

/** A read the app has and this worker does not: it changes nothing, so agents may call it. */
const refusingRead = (refusal: Refusal & { readonly effect: "read" }) =>
  defineFunction({
    ...contractOf(refusal),
    description: describe(refusal),
    error: NotOffered,
    readOnly: true,
  });

/** A write to the person's own record that refuses: declared as the write it would be, and why not. */
const refusingWrite = (refusal: Refusal & { readonly effect: "write" }) =>
  defineFunction({
    ...writeOf(refusal),
    description: describe(refusal),
    error: NotOffered,
    onBehalf: "nobody_else",
    refuses: refusal.reason,
  });

/** A send in the person's name that only refuses (person-approval's `refusing`). */
const refusingSend = (refusal: Refusal & { readonly effect: "send" }) =>
  defineFunction({
    ...writeOf(refusal),
    approvalDescribe: describeId(refusal),
    description: `${describe(refusal)} It would send in the person's name, so it is marked as a send.`,
    error: Schema.Union([NotOffered, NeedsPersonApproval]),
    onBehalf: "sends",
    refuses: refusal.reason,
  });

/** A deletion for good that only refuses (person-approval's `refusing`). */
const refusingDeletion = (refusal: Refusal & { readonly effect: "deletion" }) =>
  defineFunction({
    ...writeOf(refusal),
    approvalDescribe: describeId(refusal),
    description: `${describe(refusal)} It would delete for good, so it is marked to ask the person.`,
    error: Schema.Union([NotOffered, NeedsPersonApproval]),
    onBehalf: "deletes_for_good",
    refuses: refusal.reason,
  });

export const deleteAccount = refusingDeletion(REFUSALS.account);
export const cardioLoad = refusingRead(REFUSALS.cardioLoad);
export const challenges = refusingRead(REFUSALS.challenges);
export const watchChanges = refusingWrite(REFUSALS.changes);
export const community = refusingSend(REFUSALS.community);
export const deletePoints = refusingDeletion(REFUSALS.deletePoints);
export const editPoint = refusingWrite(REFUSALS.editPoint);
export const exportAll = refusingWrite(REFUSALS.export);
export const friends = refusingRead(REFUSALS.friends);
export const sendToFriends = refusingSend(REFUSALS.friendsSend);
export const setSettings = refusingWrite(REFUSALS.settings);
export const sharing = refusingSend(REFUSALS.sharing);
export const sleepProfile = refusingRead(REFUSALS.sleepProfile);
export const snore = refusingRead(REFUSALS.snore);
export const coaching = refusingRead(REFUSALS.coaching);
export const setDevices = refusingWrite(REFUSALS.devices);
export const listFood = refusingRead(REFUSALS.food);
export const goals = refusingWrite(REFUSALS.goals);
export const readiness = refusingRead(REFUSALS.readiness);
export const sleepScore = refusingRead(REFUSALS.sleepScore);
export const stress = refusingRead(REFUSALS.stress);
export const setTimeZone = refusingWrite(REFUSALS.timeZone);

/** What the person approving one would read; approval-gate calls them. They change nothing. */
export const describeCommunity = describeContract(community);
export const describeSendToFriends = describeContract(sendToFriends);
export const describeSharing = describeContract(sharing);
export const describeDeleteAccount = describeContract(deleteAccount);
export const describeDeletePoints = describeContract(deletePoints);
