// Every handler the worker serves, in one list for index.ts and the tests.
import {
  createSilenceLive,
  expireSilenceLive,
  getAlertRuleLive,
  listAlertRulesLive,
  listAlertsLive,
} from "./alerts.ts";
import { createAnnotationLive, listAnnotationsLive } from "./annotations.ts";
import { getDashboardLive, searchDashboardsLive } from "./dashboards.ts";
import {
  listDatasourcesLive,
  queryDatasourceLive,
  runQueryLive,
} from "./datasources.ts";

export const functions = [
  searchDashboardsLive,
  getDashboardLive,
  listDatasourcesLive,
  queryDatasourceLive,
  runQueryLive,
  listAlertRulesLive,
  getAlertRuleLive,
  listAlertsLive,
  listAnnotationsLive,
  createAnnotationLive,
  createSilenceLive,
  expireSilenceLive,
] as const;
