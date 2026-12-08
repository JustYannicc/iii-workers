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

const viaDrive = (calls: string) =>
  `google-drive, which holds Drive's origin and scopes: ${calls}.`;

/** iii's browser worker on Google's own page, signed in as the account. */
const BROWSER =
  "iii's browser worker on the spreadsheet's page, with the account signed in to Google in the browser worker's profile (a person signs in there once; nothing here signs in)";

export const fileRoutes = [
  refuse(
    copySpreadsheet,
    "make a copy",
    DRIVE,
    viaDrive("google-drive::files::copy")
  ),
  refuse(
    shareSpreadsheet,
    "share",
    DRIVE,
    viaDrive(
      "google-drive::permissions::list to find who has access, then google-drive::permissions::create, ::update or ::delete"
    )
  ),
  refuse(
    moveSpreadsheet,
    "move to a folder",
    DRIVE,
    viaDrive("google-drive::files::update with its new folder")
  ),
  refuse(
    trashSpreadsheet,
    "move to the trash",
    DRIVE,
    viaDrive("google-drive::files::update with trashed")
  ),
  refuse(
    importSpreadsheet,
    "import a file",
    `${DRIVE} The file is bytes, which connect passes only once it carries them.`,
    viaDrive(
      "google-drive::files::upload converting it to a Google Sheet; into an existing spreadsheet, its tab then copied in with google-sheets::tabs::copy or its values with google-sheets::values::update"
    )
  ),
  refuse(
    emailSpreadsheet,
    "email the spreadsheet",
    "The attachment is Drive's export, which is bytes connect does not carry yet; the mail is Gmail's; and a note to collaborators has no API.",
    `google-drive::files::download for the file, then a Gmail draft sent through gmail; a note to collaborators through ${BROWSER} (File > Email > Email collaborators).`
  ),
  refuse(
    listVersions,
    "the list of versions",
    DRIVE,
    viaDrive("google-drive::revisions::list")
  ),
  refuse(
    listComments,
    "read comments",
    DRIVE,
    viaDrive("google-drive::comments::list with replies")
  ),
  refuse(
    addComment,
    "comment, reply, resolve",
    `${DRIVE} Drive's comments on a spreadsheet are on the whole file: Drive cannot put one on a cell.`,
    `on the whole spreadsheet, ${viaDrive("google-drive::comments::create, ::update, ::delete and google-drive::replies::create (action resolve or reopen)")} On a cell: ${BROWSER} (Insert > Comment).`
  ),
  refuse(
    insertFileChip,
    "a file smart chip",
    "The Sheets API writes file chips (updateCells chipRuns) only with a Drive scope, which this worker does not ask for; asking for one later makes every account sign in again.",
    "the drive.file scope added to google-sheets, then updateCells with a rich link chip through google-sheets::spreadsheets::batch-update."
  ),
] as const;
