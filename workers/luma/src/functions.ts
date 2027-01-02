// Every function the worker serves, in one layer the worker and the tests share. They need the
// settings, and the key-value store the watcher keeps its records in.
import { Layer } from "effect";
import { serve } from "iii-effect";

import { alertLive, observeAlerts } from "./alerts.ts";
import {
  describeAccountSettingsLive,
  describeBuyLive,
  describeCancelLive,
  describeCheckInLive,
  describeFollowLive,
  describeRegisterLive,
  describeUnfollowLive,
} from "./describe.ts";
import { eventWatching } from "./event-watch.ts";
import { calendarEventsLive } from "./feeds.ts";
import {
  addGuestsLive,
  cancelEventLive,
  describeAddGuestsLive,
  describeCancelEventLive,
  previewCancelLive,
} from "./host.ts";
import {
  invitationsLive,
  myTicketLive,
  registrationFormLive,
} from "./reads.ts";
import {
  accountSettingsLive,
  buyLive,
  cancelRegistrationLive,
  checkInLive,
  followLive,
  prepareLive,
  registerLive,
  unfollowLive,
} from "./routes.ts";
import {
  addWatchLive,
  checkLive,
  listWatchesLive,
  onChangeLive,
  removeWatchLive,
  tick,
} from "./watch.ts";

/** Every handler but luma::on-change's own, which tests replace to see what is raised. */
export const handlers = [
  previewCancelLive,
  cancelEventLive,
  describeCancelEventLive,
  addGuestsLive,
  describeAddGuestsLive,
  calendarEventsLive,
  registrationFormLive,
  myTicketLive,
  invitationsLive,
  prepareLive,
  registerLive,
  buyLive,
  cancelRegistrationLive,
  followLive,
  unfollowLive,
  checkInLive,
  describeRegisterLive,
  describeBuyLive,
  describeCancelLive,
  describeFollowLive,
  describeUnfollowLive,
  describeCheckInLive,
  accountSettingsLive,
  describeAccountSettingsLive,
  addWatchLive,
  removeWatchLive,
  listWatchesLive,
  checkLive,
] as const;

export const functions = Layer.mergeAll(
  observeAlerts.pipe(
    Layer.provide(serve(...handlers, onChangeLive, alertLive))
  ),
  eventWatching.layer,
  tick.layer
);
