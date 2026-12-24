// Assets objects: everyone with the schema sees them, and automation can start from each change.
// Schemas, types and statuses are in assets-setup.ts.
import { cut, listAt, textAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect, Schema } from "effect";

import { idOf } from "../before.ts";
import { lacks } from "../lacks.ts";
import {
  attributeNames,
  attributesIn,
  connectedTo,
  objectName,
  objectTypeName,
  referringTo,
  typeOfObject,
  valueNames,
} from "../names/assets.ts";
import { asks, text } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import { service } from "../service.ts";
import { numbered, withId } from "../shows/named.ts";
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

const left = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
/** A value as Assets answers it: a text, or what it stands for, each in a place of its own. */
const Value = Schema.Struct({
  group: left(Schema.Struct({ name: text })),
  referencedObject: left(Schema.Struct({ objectKey: text })),
  status: left(Schema.Struct({ id: text })),
  user: left(Schema.Struct({ key: text })),
  value: text,
});
const Held = Schema.Struct({
  attributes: Schema.Array(
    Schema.Struct({
      objectAttributeValues: left(Schema.Array(Value)),
      objectTypeAttributeId: text,
    })
  ),
});
/** Values as a call sets them; one that Assets does not say in that way stops the change. */
const Settable = Schema.Array(Schema.Struct({ value: Schema.String }));

const asSet = ({
  group,
  referencedObject,
  status,
  user,
  value,
}: typeof Value.Type) => ({
  value:
    referencedObject?.objectKey ??
    user?.key ??
    group?.name ??
    status?.id ??
    value,
});

/** The attributes a change sets, as they are, in the shape that sets them back. */
const attributesNow = (given: Given, at: Site) =>
  at
    .send({
      method: "GET",
      params: { id: idOf(given), workspace: textAt(given, "workspaceId") },
      path: `${ASSETS}/object/{id}`,
    })
    .pipe(
      service.as(Held),
      Effect.flatMap((held) =>
        Effect.all(
          attributesIn(given).map(({ id }) =>
            Effect.succeed(
              (
                held.attributes.find(
                  (each) => each.objectTypeAttributeId === id
                )?.objectAttributeValues ?? []
              ).map(asSet)
            ).pipe(
              service.as(Settable),
              Effect.map((objectAttributeValues) => ({
                objectAttributeValues,
                objectTypeAttributeId: id,
              }))
            )
          )
        )
      ),
      Effect.map((held) => ({ attributes: held }))
    );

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
      },
      said: ["body.objectTypeId", "id", "workspaceId"],
      says: (call) =>
        `Change, for everyone, ${theObject(call)} of the type ${withId(call, "type", "body.objectTypeId")}`,
    }),
    before: attributesNow,
    mark: "sends",
    refusedFor: lacks("body.attributes", "has to hold what changes"),
    why: SEEN,
    without: NO_PICTURE,
  },
};
