// The handlers of what Google's API does not offer: each fails with NotOffered, saying why and
// naming the route planned for it, so a caller learns of the gap instead of meeting silence.
// The wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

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

/** The refusal of a write that cannot act yet: its contract says why, this names the route. */
export const notOffered = (
  contract: { readonly refuses?: string | undefined },
  capability: string,
  route: string
) => new NotOffered({ capability, reason: contract.refuses ?? "", route });

/** A read Google's API does not offer: it fails saying why, and names the capability on the event. */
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

export const restoreVersionLive = implement(
  restoreVersion,
  refusing(restoreVersion, () =>
    notOffered(
      restoreVersion,
      "restore a version",
      `${BROWSER}: File > Version history > Restore this version.`
    )
  )
);
export const nameVersionLive = implement(
  nameVersion,
  refusing(nameVersion, () =>
    notOffered(
      nameVersion,
      "name a version",
      `${BROWSER}: File > Version history > Name current version.`
    )
  )
);
export const createNamedFunctionLive = implement(
  createNamedFunction,
  refusing(createNamedFunction, () =>
    notOffered(
      createNamedFunction,
      "add a named function",
      `${BROWSER}: Data > Named functions > Add new function.`
    )
  )
);
export const insertImageLive = implement(
  insertImage,
  refusing(insertImage, () =>
    notOffered(
      insertImage,
      "an image over cells",
      `${SCRIPT} (Sheet.insertImage), or ${BROWSER}: Insert > Image > Insert image over cells.`
    )
  )
);
export const insertDrawingLive = implement(
  insertDrawing,
  refusing(insertDrawing, () =>
    notOffered(insertDrawing, "a drawing", `${BROWSER}: Insert > Drawing.`)
  )
);
export const createScriptLive = implement(
  createScript,
  refusing(createScript, () =>
    notOffered(
      createScript,
      "an Apps Script project, macros, custom functions",
      `${SCRIPT} (projects.create with parentId).`
    )
  )
);
export const linkFormLive = implement(
  linkForm,
  refusing(linkForm, () =>
    notOffered(
      linkForm,
      "a form linked to the spreadsheet",
      `${SCRIPT} (Form.setDestination), or ${BROWSER}: Tools > Create a new form.`
    )
  )
);
export const setNotificationsLive = implement(
  setNotifications,
  refusing(setNotifications, () =>
    notOffered(
      setNotifications,
      "notification settings",
      `${BROWSER}: Tools > Notification settings.`
    )
  )
);
export const askGeminiLive = implement(
  askGemini,
  refusing(askGemini, () =>
    notOffered(
      askGemini,
      "Gemini in Sheets",
      `${BROWSER}: the Gemini side panel, on an account with Gemini for Workspace.`
    )
  )
);
export const extractChipsLive = implement(
  extractChips,
  refusing(extractChips, () =>
    notOffered(
      extractChips,
      "data extraction from smart chips",
      `${BROWSER}: Data > Data extraction.`
    )
  )
);
export const publishSpreadsheetLive = implement(
  publishSpreadsheet,
  refusing(publishSpreadsheet, () =>
    notOffered(
      publishSpreadsheet,
      "publish to the web",
      "google-drive::revisions::list, then google-drive::revisions::update-any on the latest, which asks the person."
    )
  )
);
export const createTimelineLive = implement(
  createTimeline,
  refusing(createTimeline, () =>
    notOffered(
      createTimeline,
      "a timeline view",
      `${BROWSER}: Insert > Timeline.`
    )
  )
);
export const installAddOnLive = implement(
  installAddOn,
  refusing(installAddOn, () =>
    notOffered(
      installAddOn,
      "an add-on",
      `${BROWSER}: Extensions > Add-ons > Get add-ons.`
    )
  )
);

export const routes = [
  restoreVersionLive,
  nameVersionLive,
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
  createNamedFunctionLive,
  insertImageLive,
  insertDrawingLive,
  createScriptLive,
  linkFormLive,
  setNotificationsLive,
  refuse(
    checkSpelling,
    "spelling",
    "Google's APIs do not offer the spell check.",
    `${BROWSER}: Tools > Spelling > Spell check.`
  ),
  askGeminiLive,
  extractChipsLive,
  publishSpreadsheetLive,
  refuse(
    getActivity,
    "the activity dashboard",
    "Google's APIs do not offer who viewed a spreadsheet; the Drive Activity API reports edits and moves, not views.",
    `${BROWSER}: Tools > Activity dashboard.`
  ),
  createTimelineLive,
  installAddOnLive,
] as const;
