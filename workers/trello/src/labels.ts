// The labels of a board. Deleting one waits for the person's approval, then checks the label is the
// one they read about, by its name and color, since the name may be empty.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";
import { idAsShown } from "person-approval/line";

import {
  asAsked,
  handedBack,
  heldTo,
  isBoard,
  readBoard,
  wordsBefore,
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
import { fitted, quoted } from "./words.ts";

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

const LabelThere = Schema.Struct({ ...Label.fields, idBoard: Schema.String });

const readLabel = (account: string | undefined, label: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { label },
      path: "/1/labels/{label}",
      query: { fields: fieldsOf(LabelThere) },
    })
    .pipe(
      service.as(LabelThere),
      // One without a name is given back as it is taken: empty.
      Effect.map((found) => ({ ...found, name: found.name ?? "" }))
    );

const isLabel = Effect.fnUntraced(function* isLabel(label: {
  readonly account?: string;
  readonly board_name: string;
  readonly color_now: string | null;
  readonly id: string;
  readonly name_now: string;
}) {
  const { account, board_name, color_now, id, name_now } = label;
  const { color, idBoard, name } = yield* readLabel(account, id);
  yield* heldTo("label", id, color === color_now && name === name_now);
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
      const before = yield* wordsBefore(
        { color, name },
        ["color", "name"],
        readLabel(account, id)
      );
      const changed = yield* service
        .send({
          account,
          body: given({ color, name }),
          method: "PUT",
          params: { label: id },
          path: "/1/labels/{label}",
        })
        .pipe(service.as(Label));
      return yield* handedBack("label", id, changed, before, {
        color: [color, changed.color],
        name: [name, changed.name],
      });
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

/** A color as Trello names it, or that there is none. */
const colorSaid = (color: string | null) =>
  color === null ? "no color" : idAsShown(color);

export const describeDeleteLabelLive = implementDescription(
  describeDeleteLabel,
  ({
    account,
    board_name,
    color_now,
    id,
    name_now,
  }: typeof deleteLabel.input.Type) =>
    fitted(
      (most) =>
        `Delete the label ${quoted(name_now, most)} (${colorSaid(color_now)}) of the Trello board ${quoted(board_name, most)} for good and take it off every card`,
      account,
      id
    )
);

export const labelsLive = [
  listLabelsLive,
  createLabelLive,
  updateLabelLive,
  deleteLabelLive,
  describeDeleteLabelLive,
] as const;
