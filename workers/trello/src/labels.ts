// The labels of a board. Deleting one waits for the person's approval, then checks the label is the
// one they read about, by its name and color, since the name may be empty.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  heldTo,
  isBoard,
  quoted,
  readBoard,
} from "./approved.ts";
import {
  createLabel,
  deleteLabel,
  describeDeleteLabel,
  fieldsOf,
  Label,
  listLabels,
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

const LabelThere = Schema.Struct({ ...Label.fields, idBoard: Schema.String });

const isLabel = Effect.fnUntraced(function* isLabel(label: {
  readonly account?: string;
  readonly board_name: string;
  readonly color_now: string | null;
  readonly id: string;
  readonly name_now: string;
}) {
  const { account, board_name, color_now, id, name_now } = label;
  const { color, idBoard, name } = yield* service
    .send({
      account,
      method: "GET",
      params: { label: id },
      path: "/1/labels/{label}",
      query: { fields: fieldsOf(LabelThere) },
    })
    .pipe(service.as(LabelThere));
  yield* heldTo("label", id, color === color_now && (name ?? "") === name_now);
  yield* isBoard({ account, id: idBoard, name: board_name });
});

export const createLabelLive = implement(
  createLabel,
  ({ account, board_id, color, name }) =>
    Effect.gen(function* creating() {
      yield* note({ board_id });
      const { id: idBoard } = yield* readBoard(account, board_id);
      const made = yield* service
        .send({
          account,
          body: { color, idBoard, name },
          method: "POST",
          path: "/1/labels",
        })
        .pipe(service.as(Label));
      yield* asAsked(
        "label",
        made.id,
        {
          color: [color, made.color],
          name: [name, made.name],
        },
        "made"
      );
      return made;
    })
);

export const updateLabelLive = implement(
  updateLabel,
  ({ account, color, id, name }) =>
    Effect.gen(function* updating() {
      yield* note({ label_id: id });
      const changed = yield* service
        .send({
          account,
          body: given({ color, name }),
          method: "PUT",
          params: { label: id },
          path: "/1/labels/{label}",
        })
        .pipe(service.as(Label));
      yield* asAsked("label", id, {
        color: [color, changed.color],
        name: [name, changed.name],
      });
      return changed;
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

export const describeDeleteLabelLive = implementDescription(
  describeDeleteLabel,
  ({
    account,
    board_name,
    color_now,
    id,
    name_now,
  }: typeof deleteLabel.input.Type) =>
    `Delete ${labelled(color_now, name_now)} (${id}) of the Trello board ${quoted(board_name)} for good, as ${asAccount(account)}, and take it off every card`
);

export const labelsLive = [
  listLabelsLive,
  createLabelLive,
  updateLabelLive,
  deleteLabelLive,
  describeDeleteLabelLive,
] as const;
