// Personal labels made, changed and deleted. A deletion waits for the person's approval, then checks
// the label is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isLabel, quoted } from "./approved.ts";
import {
  createLabel,
  deleteLabel,
  describeDeleteLabel,
  getLabel,
  Label,
  updateLabel,
} from "./contracts.ts";
import { todoist } from "./service.ts";

export const getLabelLive = implement(getLabel, ({ account, id }) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { label: id },
      path: "/api/v1/labels/{label}",
    })
    .pipe(todoist.as(Label))
);

export const createLabelLive = implement(
  createLabel,
  ({ account, ...fields }) =>
    Effect.gen(function* creating() {
      const log = yield* EvlogLogger;
      const made = yield* todoist
        .send({
          account,
          body: given(fields),
          method: "POST",
          path: "/api/v1/labels",
        })
        .pipe(todoist.as(Label));
      log.set({ todoist: { label: made.id } });
      return made;
    })
);

export const updateLabelLive = implement(
  updateLabel,
  ({ account, id, ...fields }) =>
    todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        params: { label: id },
        path: "/api/v1/labels/{label}",
      })
      .pipe(todoist.as(Label))
);

export const deleteLabelLive = implement(
  deleteLabel,
  ({ account, id, name_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteLabel);
      yield* isLabel({ account, id, name: name_now });
      yield* todoist.send({
        account,
        method: "DELETE",
        params: { label: id },
        path: "/api/v1/labels/{label}",
      });
      return { id };
    })
);

export const describeDeleteLabelLive = implementDescription(
  describeDeleteLabel,
  ({ account, id, name_now }: typeof deleteLabel.input.Type) =>
    `Delete the Todoist label ${quoted(name_now)} (${id}) of ${asAccount(account)} for good and take it off every task, shared ones too`
);

export const labelChangesLive = [
  getLabelLive,
  createLabelLive,
  updateLabelLive,
  deleteLabelLive,
  describeDeleteLabelLive,
] as const;
