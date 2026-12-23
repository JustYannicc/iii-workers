// The labels of a board. Every change waits for the person's approval, then checks the board or
// label is the one they read about: a label by its name and color, since the name may be empty.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isBoard, listing, quoted } from "./approved.ts";
import {
  createLabel,
  deleteLabel,
  describeCreateLabel,
  describeDeleteLabel,
  describeUpdateLabel,
  fieldsOf,
  Label,
  listLabels,
  NotWhatWasApproved,
  updateLabel,
} from "./contracts.ts";
import { note, service } from "./service.ts";

/** Most labels Trello lists at once; a board has fewer. */
const MOST = 1000;

export const listLabelsLive = implement(listLabels, ({ account, board_id }) =>
  note({ board_id }).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "GET",
        params: { board: board_id },
        path: "/1/boards/{board}/labels",
        query: { fields: fieldsOf(Label), limit: MOST },
      })
    ),
    service.as(Schema.Array(Label)),
    Effect.tap((labels) => note({ labels: labels.length })),
    Effect.map((labels) => ({ labels }))
  )
);

/** A label as a person reads it: `the green label "Overdue"`. */
const labelled = (color: string | null, name: string) =>
  `the ${color ?? "colorless"} label ${quoted(name)}`;

const isLabel = Effect.fnUntraced(function* isLabel(label: {
  readonly account?: string;
  readonly color_now: string | null;
  readonly id: string;
  readonly name_now: string;
}) {
  const { account, color_now, id, name_now } = label;
  const { color, name } = yield* service
    .send({
      account,
      method: "GET",
      params: { label: id },
      path: "/1/labels/{label}",
      query: { fields: fieldsOf(Label) },
    })
    .pipe(service.as(Label));
  if (color !== color_now || (name ?? "") !== name_now) {
    yield* new NotWhatWasApproved({
      approved: labelled(color_now, name_now),
      id,
      what: "label",
    });
  }
});

export const createLabelLive = implement(
  createLabel,
  ({ account, board_id, board_name, color, name }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createLabel);
      yield* note({ board_id });
      const idBoard = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      return yield* service
        .send({
          account,
          body: { color, idBoard, name },
          method: "POST",
          path: "/1/labels",
        })
        .pipe(service.as(Label));
    })
);

export const updateLabelLive = implement(
  updateLabel,
  ({ color, name, ...label }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateLabel);
      yield* note({ label_id: label.id });
      yield* isLabel(label);
      return yield* service
        .send({
          account: label.account,
          body: given({ color, name }),
          method: "PUT",
          params: { label: label.id },
          path: "/1/labels/{label}",
        })
        .pipe(service.as(Label));
    })
);

export const deleteLabelLive = implement(deleteLabel, (label) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteLabel);
    yield* note({ label_id: label.id });
    yield* isLabel(label);
    yield* service.send({
      account: label.account,
      method: "DELETE",
      params: { label: label.id },
      path: "/1/labels/{label}",
    });
    return { id: label.id };
  })
);

export const describeCreateLabelLive = implementDescription(
  describeCreateLabel,
  ({
    account,
    board_id,
    board_name,
    color,
    name,
  }: typeof createLabel.input.Type) =>
    `Make ${labelled(color, name)} on the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}`
);

export const describeUpdateLabelLive = implementDescription(
  describeUpdateLabel,
  ({
    account,
    color,
    color_now,
    id,
    name,
    name_now,
  }: typeof updateLabel.input.Type) =>
    `Change ${labelled(color_now, name_now)} (${id}) of a Trello board, as ${asAccount(account)}, on every card that has it: ${listing(
      name !== undefined && `rename it to ${quoted(name)}`,
      color !== undefined &&
        (color === null ? "take its color away" : `color it ${color}`)
    )}`
);

export const describeDeleteLabelLive = implementDescription(
  describeDeleteLabel,
  ({ account, color_now, id, name_now }: typeof deleteLabel.input.Type) =>
    `Delete ${labelled(color_now, name_now)} (${id}) of a Trello board for good, as ${asAccount(account)}, and take it off every card`
);

export const labelsLive = [
  listLabelsLive,
  createLabelLive,
  updateLabelLive,
  deleteLabelLive,
  describeCreateLabelLive,
  describeUpdateLabelLive,
  describeDeleteLabelLive,
] as const;
