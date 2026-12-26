import { implement } from "iii-effect";
import { refusing } from "person-approval";

// The handlers of a spreadsheet as a Drive file that still fail with NotOffered, naming the Drive
// call each will make. Export and import are built, in transfer.ts.
import {
  addComment,
  copySpreadsheet,
  emailSpreadsheet,
  insertFileChip,
  listComments,
  listVersions,
  moveSpreadsheet,
  shareSpreadsheet,
  trashSpreadsheet,
} from "./contracts.ts";
import { notOffered, refuse } from "./routes.ts";

/** Why: the Drive API holds it, at its own origin and with scopes this worker does not ask for. */
const DRIVE =
  "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.";

const viaDrive = (calls: string) =>
  `google-drive, which holds Drive's origin and scopes: ${calls}.`;

/** iii's browser worker on Google's own page, signed in as the account. */
const BROWSER =
  "iii's browser worker on the spreadsheet's page, with the account signed in to Google in the browser worker's profile (a person signs in there once; nothing here signs in)";

export const copySpreadsheetLive = implement(
  copySpreadsheet,
  refusing(copySpreadsheet, () =>
    notOffered(
      copySpreadsheet,
      "make a copy",
      viaDrive(
        "google-drive::files::copy-any, which needs the person's approval"
      )
    )
  )
);
export const shareSpreadsheetLive = implement(
  shareSpreadsheet,
  refusing(shareSpreadsheet, () =>
    notOffered(
      shareSpreadsheet,
      "share",
      viaDrive(
        "google-drive::permissions::list to find who has access, then google-drive::permissions::create, ::update or ::delete, which ask the person"
      )
    )
  )
);
export const moveSpreadsheetLive = implement(
  moveSpreadsheet,
  refusing(moveSpreadsheet, () =>
    notOffered(
      moveSpreadsheet,
      "move to a folder",
      viaDrive(
        "google-drive::files::update with its new folder, or google-drive::files::update-any, which asks the person, when others have the file or a folder"
      )
    )
  )
);
export const trashSpreadsheetLive = implement(
  trashSpreadsheet,
  refusing(trashSpreadsheet, () =>
    notOffered(
      trashSpreadsheet,
      "move to the trash",
      viaDrive(
        "google-drive::files::update with trashed, or google-drive::files::update-any, which asks the person, where others have it too, it is published to the web, the account may not take it out again, or Drive does not say"
      )
    )
  )
);
export const emailSpreadsheetLive = implement(
  emailSpreadsheet,
  refusing(emailSpreadsheet, () =>
    notOffered(
      emailSpreadsheet,
      "email the spreadsheet",
      `google-drive::files::download for the file (or google-sheets::spreadsheets::export), then a Gmail draft with it attached, sent through gmail; a note to collaborators through ${BROWSER} (File > Email > Email collaborators).`
    )
  )
);
export const addCommentLive = implement(
  addComment,
  refusing(addComment, () =>
    notOffered(
      addComment,
      "comment, reply, resolve",
      `on the whole spreadsheet, ${viaDrive("google-drive::comments::create, ::update, ::delete and google-drive::replies::create (action resolve or reopen), which ask the person")} On a cell: ${BROWSER} (Insert > Comment).`
    )
  )
);
export const insertFileChipLive = implement(
  insertFileChip,
  refusing(insertFileChip, () =>
    notOffered(
      insertFileChip,
      "a file smart chip",
      "the drive.file scope added to google-sheets, then updateCells with a rich link chip through google-sheets::spreadsheets::batch-update."
    )
  )
);

export const fileRoutes = [
  copySpreadsheetLive,
  shareSpreadsheetLive,
  moveSpreadsheetLive,
  trashSpreadsheetLive,
  emailSpreadsheetLive,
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
  addCommentLive,
  insertFileChipLive,
] as const;
