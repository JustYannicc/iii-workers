// The handlers of what Google's API does not offer: each fails with NotOffered, saying why and
// naming the route planned for it, so a caller learns of the gap instead of meeting silence.
// The wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import type { Failure } from "./contracts.ts";
import {
  askGemini,
  createTimeline,
  getActivity,
  installAddOn,
  cellHistory,
  checkSpelling,
  createNamedFunction,
  createScript,
  exportSpreadsheet,
  extractChips,
  insertDrawing,
  insertImage,
  linkForm,
  listNamedFunctions,
  nameVersion,
  NotOffered,
  publishSpreadsheet,
  restoreVersion,
  setNotifications,
} from "./contracts.ts";

/** iii's browser worker on Google's own page, signed in as the account. */
const BROWSER =
  "iii's browser worker on Google's own page, with the account signed in to Google in the browser worker's profile (a person signs in there once; nothing here signs in)";

/** A google-apps-script service on connect, with its own origin and the script scopes. */
const SCRIPT =
  "the Apps Script API (script.googleapis.com, scopes script.projects and the script's own) as a google-apps-script service on connect, running a script bound to the spreadsheet";

export const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof Failure.Type>,
  capability: string,
  reason: string,
  route: string
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ not_offered: capability });
      return yield* new NotOffered({ capability, reason, route });
    })
  );

export const routes = [
  refuse(
    restoreVersion,
    "restore a version",
    "Drive's revisions API lists a spreadsheet's versions and exports them, but cannot make one current again.",
    `${BROWSER}: File > Version history > Restore this version.`
  ),
  refuse(
    nameVersion,
    "name a version",
    "Neither the Sheets nor the Drive API can name a version of a Google Sheet.",
    `${BROWSER}: File > Version history > Name current version.`
  ),
  refuse(
    cellHistory,
    "a cell's edit history",
    "Google's APIs do not offer the edit history of a cell.",
    `${BROWSER}: right-click > Show edit history.`
  ),
  refuse(
    listNamedFunctions,
    "list named functions",
    "The Sheets API does not read named functions.",
    `${BROWSER}: Data > Named functions.`
  ),
  refuse(
    createNamedFunction,
    "add a named function",
    "The Sheets API does not write named functions.",
    `${BROWSER}: Data > Named functions > Add new function.`
  ),
  refuse(
    insertImage,
    "an image over cells",
    "The Sheets API places charts over cells but not images; Apps Script's Sheet.insertImage does, behind a second origin. An image in a cell works now: =IMAGE(url) through google-sheets::values::update with USER_ENTERED.",
    `${SCRIPT} (Sheet.insertImage), or ${BROWSER}: Insert > Image > Insert image over cells.`
  ),
  refuse(
    insertDrawing,
    "a drawing",
    "Google's APIs do not make drawings in a spreadsheet.",
    `${BROWSER}: Insert > Drawing.`
  ),
  refuse(
    createScript,
    "an Apps Script project, macros, custom functions",
    "The Apps Script API makes a project bound to a spreadsheet (projects.create with parentId), but it lives at script.googleapis.com, a second origin connect cannot send to from this service, and needs the script.projects scope this worker does not ask for.",
    `${SCRIPT} (projects.create with parentId).`
  ),
  refuse(
    linkForm,
    "a form linked to the spreadsheet",
    "The Forms API makes forms but cannot set where their responses go; Apps Script's Form.setDestination can, behind a second origin.",
    `${SCRIPT} (Form.setDestination), or ${BROWSER}: Tools > Create a new form.`
  ),
  refuse(
    setNotifications,
    "notification settings",
    "Google's APIs do not offer a spreadsheet's notification rules.",
    `${BROWSER}: Tools > Notification settings.`
  ),
  refuse(
    checkSpelling,
    "spelling",
    "Google's APIs do not offer the spell check.",
    `${BROWSER}: Tools > Spelling > Spell check.`
  ),
  refuse(
    askGemini,
    "Gemini in Sheets",
    "Gemini in Sheets has no API; the Gemini API cannot open the person's spreadsheet as the side panel does.",
    `${BROWSER}: the Gemini side panel, on an account with Gemini for Workspace.`
  ),
  refuse(
    extractChips,
    "data extraction from smart chips",
    "The Sheets API reads and writes chips, but not the data extraction columns.",
    `${BROWSER}: Data > Data extraction.`
  ),
  refuse(
    exportSpreadsheet,
    "download or print",
    "Drive exports a spreadsheet as xlsx, ods or pdf, which are files, and connect passes only JSON and text today; Drive's csv and tsv cover the first tab only (the first tab as CSV works now through google-drive's read). One tab, and print settings, need Google's export address on docs.google.com, a second origin.",
    "google-drive's download (Drive files.export) once connect carries bytes; one tab and print settings through Google's export address on docs.google.com as a second origin."
  ),
  refuse(
    publishSpreadsheet,
    "publish to the web",
    "Publishing is Drive's (revisions.update with published), which needs a Drive scope this worker does not ask for.",
    "google-drive, which holds Drive's scopes: revisions.list, then revisions.update { published, publishAuto } on the latest revision."
  ),
  refuse(
    getActivity,
    "the activity dashboard",
    "Google's APIs do not offer who viewed a spreadsheet; the Drive Activity API reports edits and moves, not views.",
    `${BROWSER}: Tools > Activity dashboard.`
  ),
  refuse(
    createTimeline,
    "a timeline view",
    "The Sheets API does not make timeline views.",
    `${BROWSER}: Insert > Timeline.`
  ),
  refuse(
    installAddOn,
    "an add-on",
    "Google's APIs do not install Workspace Marketplace add-ons for a person.",
    `${BROWSER}: Extensions > Add-ons > Get add-ons.`
  ),
] as const;
