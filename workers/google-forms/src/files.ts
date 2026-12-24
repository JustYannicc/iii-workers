// The handlers of a form as a file in Drive: each checks the file is a Google Form, then calls
// the google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import { copyFile, updateFile } from "google-drive/contracts";
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  copyForm,
  NeedsAnotherRoute,
  renameForm,
  describeShareForm,
  shareForm,
  trashForm,
} from "./contracts.ts";
import { drive, theForm } from "./drive.ts";

const editLink = (id: string) =>
  `https://docs.google.com/forms/d/${encodeURIComponent(id)}/edit`;

export const copyFormLive = implement(copyForm, (input) =>
  Effect.gen(function* copy() {
    const { file } = yield* theForm(input);
    const made = yield* drive(copyFile, {
      ...file,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.folder_id === undefined ? {} : { parent_id: input.folder_id }),
    });
    return { edit_link: made.web_link ?? editLink(made.id), id: made.id };
  })
);

export const trashFormLive = implement(trashForm, (input) =>
  Effect.gen(function* trash() {
    const { file } = yield* theForm(input);
    const changed = yield* drive(updateFile, {
      ...file,
      trashed: input.restore !== true,
    });
    return { id: changed.id, trashed: changed.trashed };
  })
);

export const renameFormLive = implement(renameForm, (input) =>
  Effect.gen(function* rename() {
    const { file } = yield* theForm(input);
    const changed = yield* drive(updateFile, { ...file, name: input.name });
    return { id: changed.id, name: changed.name };
  })
);

export const shareFormLive = implement(
  shareForm,
  refusing(
    shareForm,
    (input) =>
      new NeedsAnotherRoute(
        input.role === "responder"
          ? {
              capability: "letting people respond to a form",
              route:
                "google-drive::permissions::create, once it sets view: published, the permission Drive gives a form's responders",
            }
          : {
              capability: "sharing a form",
              route: "google-drive::permissions::create, which asks the person",
            }
      )
  )
);
export const describeShareFormLive = implementDescription(
  describeShareForm,
  describeShareForm.line
);

export const fileHandlers = [
  copyFormLive,
  trashFormLive,
  renameFormLive,
  shareFormLive,
  describeShareFormLive,
] as const;
