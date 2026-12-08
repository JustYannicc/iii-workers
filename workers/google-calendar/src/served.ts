// Every function this worker serves, in one place for the worker and its tests.
import { serve } from "iii-effect";

import {
  deleteRuleLive,
  getColorsLive,
  getRuleLive,
  getSettingLive,
  listRulesLive,
  listSettingsLive,
  shareCalendarLive,
  updateRuleLive,
} from "./access.ts";
import { agendaLive, freeBusyLive, listCalendarsLive } from "./agenda.ts";
import {
  addListEntryLive,
  clearCalendarLive,
  createCalendarLive,
  deleteCalendarLive,
  getCalendarLive,
  getListEntryLive,
  removeListEntryLive,
  transferCalendarLive,
  updateCalendarLive,
  updateListEntryLive,
} from "./calendars.ts";
import {
  deleteEventLive,
  moveEventLive,
  quickAddLive,
  respondLive,
} from "./event-actions.ts";
import {
  createEventLive,
  getEventLive,
  importEventLive,
  listEventsLive,
  listInstancesLive,
  updateEventLive,
} from "./events.ts";

export const functions = serve(
  agendaLive,
  listCalendarsLive,
  freeBusyLive,
  getEventLive,
  listEventsLive,
  listInstancesLive,
  createEventLive,
  updateEventLive,
  importEventLive,
  respondLive,
  deleteEventLive,
  moveEventLive,
  quickAddLive,
  getCalendarLive,
  createCalendarLive,
  updateCalendarLive,
  deleteCalendarLive,
  clearCalendarLive,
  transferCalendarLive,
  getListEntryLive,
  addListEntryLive,
  updateListEntryLive,
  removeListEntryLive,
  listRulesLive,
  getRuleLive,
  shareCalendarLive,
  updateRuleLive,
  deleteRuleLive,
  getColorsLive,
  listSettingsLive,
  getSettingLive
);
