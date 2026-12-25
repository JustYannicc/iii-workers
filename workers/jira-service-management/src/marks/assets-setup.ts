// What everybody's Assets objects are: schemas, object types, statuses, kinds of reference, and
// imports that stop. The line names each and says how far it reaches; deleting one, its attributes,
// inheritance and running an import are in everyone.ts, and always refuse.
import { exact, shownId, valueAt, whole, words } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";

import { idOf, kept } from "../before.ts";
import { sameSchema, sameStatus, sameType } from "../filled.ts";
import { changesNothing, lacks } from "../lacks.ts";
import {
  EVERY_SCHEMA,
  iconName,
  importName,
  RUN,
  runNow,
  runsNow,
  schemaName,
  statusName,
  statusOf,
  typeName,
  typePlace,
} from "../names/assets.ts";
import { asks } from "../names/reads.ts";
import { calledWithId, withId } from "../shows/named.ts";
import { ASSETS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const now = (path: string, fields: readonly string[]) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { id: idOf(given), workspace: idOf(given, "workspaceId") },
        path: `${ASSETS}${path}`,
      }),
    fields
  );

const SEEN = "Everybody who uses Assets sees it.";
const INHERITANCE =
  "it changes which attributes every type below has, and no line says what follows for the objects";
const WITHOUT = {
  "body.abstractObjectType": INHERITANCE,
  "body.inherited": INHERITANCE,
};

const SCHEMA = {
  "body.description": words("about"),
  "body.displayName": exact("shown as"),
} satisfies Readonly<Record<string, Show>>;
const SCHEMA_CHANGES = {
  ...SCHEMA,
  "body.name": exact("called"),
  "body.objectSchemaKey": exact("with the key"),
};
const TYPE = {
  "body.description": words("about"),
  "body.displayName": exact("shown as"),
  "body.iconId": calledWithId("with the icon", "icon"),
} satisfies Readonly<Record<string, Show>>;
const TYPE_CHANGES = { ...TYPE, "body.name": exact("called") };

const CATEGORIES = new Map([
  [0, "inactive (red)"],
  [1, "active (green)"],
  [2, "pending (yellow)"],
]);
/** Atlassian's three kinds of status, by its own numbers; another refuses the call. */
const category: Show = (value) => {
  const said = Predicate.isNumber(value) ? CATEGORIES.get(value) : undefined;
  return said === undefined ? undefined : `counting as ${said}`;
};
const STATUS = {
  "body.category": category,
  "body.description": words("about"),
  "body.displayName": exact("shown as"),
} satisfies Readonly<Record<string, Show>>;

const schema = { schema: schemaName("body.objectSchemaId") };
const ofNone = (given: Given) =>
  (valueAt(given, "body", "objectSchemaId") ?? null) === null;
/** Whose the new thing is: one schema's, or everybody's when the call names none. */
const forWhom = (
  call: Pick<LineOf<"schema">, "given" | "most" | "name" | "text">
) =>
  ofNone(call.given)
    ? "WHOLE SITE, for every schema"
    : `For the schema ${withId(call, "schema", "body.objectSchemaId")}`;

/** Assets' own searches, automation and apps know a thing by its name. */
const renamed = <K extends string>(
  { given, name }: Pick<LineOf<K>, "given" | "name">,
  key: K
) => {
  const next = valueAt(given, "body", "name");
  if (next === undefined || next === name(key)) {
    return "";
  }
  const shown =
    valueAt(given, "body", "displayName") === undefined
      ? ". Shown by it too where the old name was shown"
      : "";
  return `${shown}. Searches and rules by the old name may stop working`;
};
const SHOWN_TOO =
  "A new name is sent as the shown one (displayName) too, where that is the old name now and the call gives none.";

const theImport = (call: Pick<LineOf<"source">, "most" | "name" | "text">) =>
  `the import ${withId(call, "source", "importSourceId")}`;

export const assetsSetup: DeskMarks = {
  "assets::cancel-import": {
    asks: asks({
      names: { now: runNow, source: importName("importSourceId") },
      said: ["importExecutionId", "importSourceId", "workspaceId"],
      says: (call) =>
        `Stop ${theImport(call)}: its run ${whole(call.text("importExecutionId"))} has ${call.name("now")}. What it has already changed may stay so, half done`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      valueAt(given, "names", "now") === RUN.going
        ? undefined
        : `names.now has to be: ${RUN.going}. A run that has ended has nothing to stop`,
    why: "Objects everybody uses can be left half imported.",
  },
  "assets::delete-import-schedule": {
    asks: asks({
      names: { runs: runsNow, source: importName("importSourceId") },
      said: ["importScheduleId", "importSourceId", "workspaceId"],
      says: (call) =>
        `Delete for good when ${theImport(call)} runs by itself, now ${whole(call.name("runs"))}. The import stays, but its objects no longer follow what it reads`,
    }),
    mark: "sends",
    why: "Objects everybody uses are no longer brought up to date.",
  },
  "assets::object-type-change-position": {
    asks: asks({
      names: {
        now: typePlace,
        parent: typeName("body.toObjectTypeId"),
        type: typeName(),
      },
      said: ["body.position", "body.toObjectTypeId", "id", "workspaceId"],
      says: (call) =>
        `Move the object type ${withId(call, "type", "id")}, for everybody, from place ${whole(call.name("now"))} to ${call.text("body.position")} under ${withId(call, "parent", "body.toObjectTypeId")}. It can gain or lose the attributes of the type above it`,
    }),
    before: now("/objecttype/{id}", ["parentObjectTypeId", "position"]),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.position", "has to be the new place")(given) ??
      lacks(
        "body.toObjectTypeId",
        "has to name the type it goes under: Atlassian does not say where it goes without one"
      )(given),
    why: SEEN,
  },
  "assets::object-type-create": {
    asks: asks({
      also: TYPE,
      names: {
        ...schema,
        icon: iconName("body.iconId"),
        parent: typeName("body.parentObjectTypeId"),
      },
      said: [
        "body.name",
        "body.objectSchemaId",
        "body.parentObjectTypeId",
        "workspaceId",
      ],
      says: (call) =>
        `${forWhom(call)}: add the object type ${whole(call.text("body.name"))}${call.name("parent") === "" ? "" : ` under ${withId(call, "parent", "body.parentObjectTypeId")}`}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.objectSchemaId", "has to name the schema")(given),
    why: SEEN,
    without: WITHOUT,
  },
  "assets::object-type-update": {
    asks: asks({
      also: TYPE_CHANGES,
      names: { icon: iconName("body.iconId"), type: typeName() },
      said: ["id", "workspaceId"],
      says: (call) =>
        `Change the object type ${withId(call, "type", "id")} for everybody who sees its objects${renamed(call, "type")}`,
    }),
    before: now("/objecttype/{id}", [
      "abstractObjectType",
      "description",
      "displayName",
      "icon",
      "inherited",
      "name",
    ]),
    filled: sameType,
    mark: "sends",
    note: SHOWN_TOO,
    refusedFor: changesNothing(TYPE_CHANGES),
    why: SEEN,
    without: WITHOUT,
  },
  "assets::reference-type-create": {
    asks: asks({
      also: {
        "body.color": exact("in the colour"),
        "body.description": words("about"),
        "body.displayName": exact("shown as"),
      },
      names: schema,
      said: ["body.name", "body.objectSchemaId", "workspaceId"],
      says: (call) =>
        `${forWhom(call)}: add ${whole(call.text("body.name"))} to the kinds of reference between objects`,
    }),
    mark: "sends",
    why: SEEN,
  },
  "assets::schema-create": {
    asks: asks({
      also: SCHEMA,
      said: ["body.name", "body.objectSchemaKey", "workspaceId"],
      says: ({ text }) =>
        `Make the Assets object schema ${whole(text("body.name"))} with the key ${whole(text("body.objectSchemaKey"))} in the workspace ${shownId(text("workspaceId"))}, seen by whom this site's own roles say`,
    }),
    mark: "sends",
    why: SEEN,
  },
  "assets::schema-update": {
    asks: asks({
      also: SCHEMA_CHANGES,
      names: { schema: schemaName() },
      said: ["id", "workspaceId"],
      says: (call) =>
        `Change the Assets object schema ${withId(call, "schema", "id")} for everybody who sees it${renamed(call, "schema")}`,
    }),
    before: now("/objectschema/{id}", [
      "description",
      "displayName",
      "name",
      "objectSchemaKey",
    ]),
    filled: sameSchema,
    mark: "sends",
    note: SHOWN_TOO,
    refusedFor: changesNothing(SCHEMA_CHANGES),
    why: SEEN,
  },
  "assets::status-create": {
    asks: asks({
      also: STATUS,
      names: schema,
      said: ["body.name", "body.objectSchemaId", "workspaceId"],
      says: (call) =>
        `${forWhom(call)}: add the status ${whole(call.text("body.name"))} an object can have`,
    }),
    mark: "sends",
    why: SEEN,
  },
  "assets::status-update": {
    asks: asks({
      also: STATUS,
      names: { ...schema, now: statusOf, status: statusName() },
      said: ["body.name", "body.objectSchemaId", "id", "workspaceId"],
      says: (call) =>
        `${forWhom(call)}: change the status ${withId(call, "status", "id")} of ${whole(call.name("now"))} to ${whole(call.text("body.name"))} everywhere${renamed(call, "status")}`,
    }),
    before: now("/config/statustype/{id}", [
      "category",
      "description",
      "displayName",
      "name",
      "objectSchemaId",
    ]),
    filled: sameStatus,
    mark: "sends",
    note: SHOWN_TOO,
    refusedFor: (given) =>
      ofNone(given) === (valueAt(given, "names", "now") === EVERY_SCHEMA)
        ? undefined
        : "body.objectSchemaId has to be the schema the status belongs to, and left out only for one of every schema",
    why: "Every object that has it shows it.",
  },
};
