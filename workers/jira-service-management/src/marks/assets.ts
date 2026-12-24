// Assets objects: everyone with the schema sees them, and automation can start from each change.
// Schemas, types and statuses are in assets-setup.ts.
import { cut, listAt, textAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect, Schema } from "effect";

import { idOf } from "../before.ts";
import { sameObject } from "../filled.ts";
import { lacks, notNumbers } from "../lacks.ts";
import {
  HeldObject,
  attributeNames,
  attributesIn,
  attributesOf,
  connectedTo,
  objectName,
  objectTypeName,
  referringTo,
  settableAs,
  typeOfObject,
  valueNames,
  valuesDropped,
} from "../names/assets.ts";
import { unsaid } from "../names/dropped.ts";
import { asks } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import { service } from "../service.ts";
import { noLonger, numbered, withId } from "../shows/named.ts";
import { every, hasOnly, isRecord } from "../shows/parts.ts";
import { ASSETS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const PICTURE = "a line cannot show a picture";
const NO_PICTURE = {
  "body.avatarUUID": PICTURE,
  "body.hasAvatar": PICTURE,
};
const SEEN =
  "Everyone with its schema sees it, and automation can start from it.";

/** Whether an attribute of a call holds its id and its values, and nothing else. */
const isWhole = (attribute: Schema.Json | undefined) =>
  isRecord(attribute) &&
  hasOnly(attribute, ["objectAttributeValues", "objectTypeAttributeId"]) &&
  listAt(attribute, "objectAttributeValues").every(
    (value) => isRecord(value) && hasOnly(value, ["value"])
  );

/** Each attribute by its name, with what its values read as, and what is sent where that differs. */
const attributes: Show = (value, { given, most, names }) => {
  const held = listAt({ value }, "value");
  const read = names("values");
  let next = 0;
  const said = (sent: string) => {
    const { [next]: reads } = read;
    next += 1;
    if (reads === undefined) {
      return;
    }
    return reads === sent
      ? cut(sent, most)
      : `${whole(reads)} (${whole(sent)})`;
  };
  return every(
    attributesIn(given).map(({ values }, at) => {
      const { [at]: called } = names("attributes");
      const list = every(values.map(said));
      return called === undefined || list === undefined || !isWhole(held[at])
        ? undefined
        : `${whole(called)} ${list.length === 0 ? "EMPTY" : list.join(" + ")}`;
    })
  )?.join(", ");
};

const theObject = ({ most, name }: Pick<LineOf<"object">, "most" | "name">) =>
  `the object ${numbered(name("object"), most)}`;

/** Values as a call sets them; one that Assets does not say in that way stops the change. */
const Settable = Schema.Array(Schema.Struct({ value: Schema.String }));

/**
 * The attributes of the object as they are, in the shape that sets them back: those the call
 * changes, and every other one that holds something and can be set. Assets writes the rest itself.
 */
const attributesNow = (given: Given, at: Site) =>
  Effect.gen(function* attributesRead() {
    const kinds = yield* attributesOf(at, given);
    const { attributes: held } = yield* at
      .send({
        method: "GET",
        params: { id: idOf(given), workspace: textAt(given, "workspaceId") },
        path: `${ASSETS}/object/{id}`,
      })
      .pipe(service.as(HeldObject));
    const changed = attributesIn(given).map(({ id }) => id);
    const others = held.flatMap(({ objectTypeAttributeId, ...each }) => {
      const id = objectTypeAttributeId ?? "";
      const isWritten =
        kinds.find((kind) => kind.id === id)?.editable === false;
      return changed.includes(id) ||
        isWritten ||
        (each.objectAttributeValues ?? []).length === 0
        ? []
        : [id];
    });
    const settable = yield* Effect.all(
      [...changed, ...others].map((id) =>
        Effect.succeed(
          (
            held.find((each) => each.objectTypeAttributeId === id)
              ?.objectAttributeValues ?? []
          ).map(settableAs)
        ).pipe(
          service.as(Settable),
          Effect.map((objectAttributeValues) => ({
            objectAttributeValues,
            objectTypeAttributeId: id,
          }))
        )
      )
    );
    return { attributes: settable };
  });

export const assets: DeskMarks = {
  "assets::object-create": {
    asks: asks({
      also: { "body.attributes": attributes },
      names: {
        attributes: attributeNames,
        type: objectTypeName,
        values: valueNames,
      },
      said: ["body.objectTypeId", "workspaceId"],
      says: (call) =>
        `Add an object of the type ${withId(call, "type", "body.objectTypeId")} to Assets, for everyone who sees them`,
    }),
    mark: "sends",
    refusedFor: lacks("body.attributes", "has to hold its name at least"),
    why: SEEN,
    without: NO_PICTURE,
  },
  "assets::object-delete": {
    asks: asks({
      names: {
        object: objectName,
        objects: referringTo,
        requests: connectedTo,
        type: typeOfObject,
      },
      said: ["id", "workspaceId"],
      says: (call) =>
        `Delete for good, for everyone, ${theObject(call)} of the type ${whole(call.name("type"))}. ${call.name("requests")} requests and issues and ${call.name("objects")} other objects point to it, and lose that`,
    }),
    mark: "sends",
    refusedFor: notNumbers("objects", "requests"),
    why: "Atlassian: deleting an object cannot be undone.",
  },
  "assets::object-update": {
    asks: asks({
      also: { "body.attributes": attributes },
      names: {
        attributes: attributeNames,
        object: objectName,
        type: objectTypeName,
        values: valueNames,
        // Last, so that what the call is about is held first.
        dropped: valuesDropped,
      },
      said: ["body.objectTypeId", "id", "workspaceId"],
      says: (call) =>
        `Change, for everyone, ${theObject(call)} of the type ${withId(call, "type", "body.objectTypeId")}${noLonger(call, "with")}`,
    }),
    before: attributesNow,
    filled: sameObject,
    mark: "sends",
    note: "Atlassian does not say whether the object's own picture stays.",
    refusedFor: (given) =>
      lacks("body.attributes", "has to hold what changes")(given) ??
      unsaid(valuesDropped)(given),
    why: SEEN,
    without: NO_PICTURE,
  },
};
