// The handlers of a spreadsheet as a Drive file: each fails with NotOffered until google-drive's
// route is built, naming the Drive call it will make.
import {
  addComment,
  copySpreadsheet,
  emailSpreadsheet,
  importSpreadsheet,
  insertFileChip,
  listComments,
  listVersions,
  moveSpreadsheet,
  shareSpreadsheet,
  trashSpreadsheet,
} from "./contracts.ts";
import { refuse } from "./routes.ts";

/** Why: the Drive API holds it, at its own origin and with scopes this worker does not ask for. */
const DRIVE =
  "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.";

const viaDrive = (call: string) =>
  `google-drive, which holds Drive's origin and scopes: ${call}.`;

export const fileRoutes = [
  refuse(copySpreadsheet, "make a copy", DRIVE, viaDrive("files.copy")),
  refuse(
    shareSpreadsheet,
    "share",
    DRIVE,
    viaDrive("permissions.create and permissions.update")
  ),
  refuse(
    moveSpreadsheet,
    "move to a folder",
    DRIVE,
    viaDrive("files.update with addParents and removeParents")
  ),
  refuse(
    trashSpreadsheet,
    "move to the trash",
    DRIVE,
    viaDrive("files.update with trashed")
  ),
  refuse(
    importSpreadsheet,
    "import a file",
    `${DRIVE} The file is bytes, which connect passes only once it carries them.`,
    viaDrive("files.create with the Google Sheets type, converting the upload")
  ),
  refuse(
    emailSpreadsheet,
    "email as an attachment",
    "The file is Drive's export, which is bytes connect does not carry yet, and the mail is Gmail's.",
    "google-drive's export once connect carries bytes, then a Gmail draft with the file sent through gmail."
  ),
  refuse(
    listVersions,
    "the list of versions",
    DRIVE,
    viaDrive("revisions.list")
  ),
  refuse(
    listComments,
    "read comments",
    DRIVE,
    viaDrive("comments.list with replies")
  ),
  refuse(
    addComment,
    "comment, reply, resolve",
    DRIVE,
    viaDrive("comments.create, replies.create (action resolve)")
  ),
  refuse(
    insertFileChip,
    "a file smart chip",
    "The Sheets API writes file chips (updateCells chipRuns) only with a Drive scope, which this worker does not ask for; asking for one later makes every account sign in again.",
    "the drive.file scope added to google-sheets, then updateCells with a rich link chip through google-sheets::spreadsheets::batch-update."
  ),
] as const;
