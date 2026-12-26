// What an Assets object, its type and its attributes are called. A value of an attribute is a text,
// or stands for something else: another object by its key, a person, a status. The call says what
// each reads as, and the line shows both where they differ.
import { listAt, one, several, shownId, textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { ASSETS } from "../site.ts";
import { droppedOf } from "./dropped.ts";
import { all, has, idAt, known, people, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

/** Whose a status is that belongs to no schema. */
export const EVERY_SCHEMA = "every schema";

const at = (site: Site, given: Given, path: string, id: string) =>
  site.send({
    method: "GET",
    params: { id, workspace: idAt(given, "workspaceId") },
    path: `${ASSETS}${path}`,
  });

const typeAt = (site: Site, given: Given, id: string) =>
  at(site, given, "/objecttype/{id}", id).pipe(
    service.as(Schema.Struct({ name: text })),
    Effect.map(({ name }) => known(name))
  );

export const objectTypeName: Reads = one({
  description:
    "The object type's name (jira-service-management::assets::object-type-find).",
  of: ["body.objectTypeId", "workspaceId"],
  read: (given, site) => typeAt(site, given, idAt(given, "body.objectTypeId")),
});

/** What Assets itself calls the thing at `path` whose id stands in `field`; none when none does. */
const setup =
  (path: string, what: string) =>
  (field = "id"): Reads =>
    one({
      description: what,
      of: [field, "workspaceId"],
      read: (given, site) =>
        at(site, given, path, idAt(given, field)).pipe(
          service.as(Schema.Struct({ name: text })),
          Effect.map(({ name }) => known(name))
        ),
      when: has(field),
    });
export const schemaName = setup(
  "/objectschema/{id}",
  "The object schema's name (jira-service-management::assets::schema-list)."
);
export const typeName = setup(
  "/objecttype/{id}",
  "The object type's name (jira-service-management::assets::object-type-find)."
);
export const iconName = setup(
  "/icon/{id}",
  "The icon's name (jira-service-management::assets::icon-find-global-icons)."
);
export const statusName = setup(
  "/config/statustype/{id}",
  "The status's name (jira-service-management::assets::status-list)."
);
export const importName = setup(
  "/importsource/{id}",
  "The import source's name (jira-service-management::assets::get-import-source)."
);

/** Whose a status is: one schema's, or every schema's when it names none. */
export const statusOf: Reads = one({
  description:
    "The name of the object schema the status belongs to, or: every schema (jira-service-management::assets::status-find, objectSchemaId).",
  of: [],
  read: (given, site) =>
    at(site, given, "/config/statustype/{id}", idAt(given, "id")).pipe(
      service.as(Schema.Struct({ name: text, objectSchemaId: text })),
      Effect.flatMap(({ name, objectSchemaId }) => {
        const schema = known(objectSchemaId) ?? "";
        if (known(name) === undefined) {
          return Effect.succeed(undefined);
        }
        return schema === ""
          ? Effect.succeed(EVERY_SCHEMA)
          : at(site, given, "/objectschema/{id}", schema).pipe(
              service.as(Schema.Struct({ name: text })),
              Effect.map((found) => known(found.name))
            );
      })
    ),
});

/** Where a type stands now: under which other, and at which place there. */
export const typePlace: Reads = one({
  description:
    "Where the object type stands now: its place, then the type above it by name, as in: 2 under Hardware, or: 0 under none (jira-service-management::assets::object-type-find, position and parentObjectTypeId).",
  of: [],
  read: (given, site) =>
    at(site, given, "/objecttype/{id}", idAt(given, "id")).pipe(
      service.as(
        Schema.Struct({
          parentObjectTypeId: Schema.optionalKey(
            Schema.NullOr(Schema.Union([Schema.Finite, Schema.String]))
          ),
          position: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
        })
      ),
      Effect.flatMap(({ parentObjectTypeId, position }) => {
        if ((position ?? undefined) === undefined) {
          return Effect.succeed(undefined);
        }
        return (parentObjectTypeId ?? undefined) === undefined
          ? Effect.succeed(`${position} under none`)
          : typeAt(site, given, String(parentObjectTypeId)).pipe(
              Effect.map((name) =>
                name === undefined ? undefined : `${position} under ${name}`
              )
            );
      })
    ),
});

/**
 * The two of Atlassian's statuses that end a run.
 * https://developer.atlassian.com/cloud/assets/imports-rest-api-guide/workflow/
 */
const OVER = new Set(["CANCELLED", "DONE"]);
/** Whether a run of an import is over. */
export const RUN = { ended: "ended", going: "not ended" } as const;
export const runNow: Reads = one({
  description:
    "Whether the run is over: ended when jira-service-management::assets::status-of-import-execution answers the status DONE or CANCELLED, else: not ended.",
  of: [],
  read: (given, site) =>
    site
      .send({
        method: "GET",
        params: {
          run: idAt(given, "importExecutionId"),
          source: idAt(given, "importSourceId"),
          workspace: idAt(given, "workspaceId"),
        },
        path: `${ASSETS}/importsource/{source}/executions/{run}/status`,
      })
      .pipe(
        service.as(Schema.Struct({ status: text })),
        Effect.map(({ status }) => {
          const said = OVER.has(status ?? "") ? RUN.ended : RUN.going;
          return known(status) === undefined ? undefined : said;
        })
      ),
});

/** When an import runs by itself. */
export const runsNow: Reads = one({
  description:
    "When it runs now: runInterval, then startTime, as in: P1D from 2027-01-04T08:00:00Z (jira-service-management::assets::get-import-schedule).",
  of: ["importScheduleId"],
  read: (given, site) =>
    site
      .send({
        method: "GET",
        params: {
          schedule: idAt(given, "importScheduleId"),
          source: idAt(given, "importSourceId"),
          workspace: idAt(given, "workspaceId"),
        },
        path: `${ASSETS}/importsource/{source}/importschedule/{schedule}`,
      })
      .pipe(
        service.as(Schema.Struct({ runInterval: text, startTime: text })),
        Effect.map(({ runInterval, startTime }) =>
          all([known(runInterval), known(startTime)])?.join(" from ")
        )
      ),
});

const Found = Schema.Struct({
  label: text,
  objectKey: text,
  objectType: Schema.optionalKey(Schema.NullOr(Schema.Struct({ name: text }))),
});
const objectAt = (site: Site, given: Given) =>
  at(site, given, "/object/{id}", idAt(given, "id")).pipe(service.as(Found));

export const objectName: Reads = one({
  description:
    "The object's key, then its label, as in: ITSM-88 Ada's laptop (jira-service-management::assets::object-find).",
  of: ["id", "workspaceId"],
  read: (given, site) =>
    objectAt(site, given).pipe(
      Effect.map(({ label, objectKey }) =>
        all([known(objectKey), known(label)])?.join(" ")
      )
    ),
});

export const typeOfObject: Reads = one({
  description: "What kind of object it is, by the name of its type.",
  of: [],
  read: (given, site) =>
    objectAt(site, given).pipe(
      Effect.map(({ objectType }) => known(objectType?.name))
    ),
});

/** How many requests have the object: they lose it with its deletion. */
export const connectedTo: Reads = one({
  description:
    "How many requests and issues have it, as a number (jira-service-management::assets::object-connected-tickets, how many tickets).",
  of: [],
  read: (given, site) =>
    at(
      site,
      given,
      "/objectconnectedtickets/{id}/tickets",
      idAt(given, "id")
    ).pipe(
      service.as(Schema.Struct({ tickets: Schema.Array(Schema.Unknown) })),
      Effect.map(({ tickets }) => String(tickets.length))
    ),
});

/** How many other objects point to it: their link goes with it. */
export const referringTo: Reads = one({
  description:
    "How many other objects point to it, as a number (jira-service-management::assets::object-find-references, numberOfReferencedObjects of each added up; 0 when it answers none).",
  of: [],
  read: (given, site) =>
    at(site, given, "/object/{id}/referenceinfo", idAt(given, "id")).pipe(
      service.as(
        Schema.Array(
          Schema.Struct({
            numberOfReferencedObjects: Schema.optionalKey(
              Schema.NullOr(Schema.Finite)
            ),
          })
        )
      ),
      Effect.map((kinds) => {
        const counts = kinds.flatMap(
          ({ numberOfReferencedObjects }) => numberOfReferencedObjects ?? []
        );
        return counts.length === kinds.length
          ? String(counts.reduce((sum, count) => sum + count, 0))
          : undefined;
      })
    ),
});

/** Each attribute a call sets, and its values. */
export const attributesIn = (given: Given) =>
  listAt(given, "body", "attributes").map((attribute) => ({
    id: textAt(attribute, "objectTypeAttributeId") ?? "",
    values: listAt(attribute, "objectAttributeValues").map(
      (value) => textAt(value, "value") ?? ""
    ),
  }));

const Attribute = Schema.Struct({
  editable: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  id: text,
  name: text,
  type: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});
/** Every attribute an object of the call's type can have. */
export const attributesOf = (site: Site, given: Given) =>
  at(
    site,
    given,
    "/objecttype/{id}/attributes",
    idAt(given, "body.objectTypeId")
  ).pipe(service.as(Schema.Array(Attribute)));

export const attributeNames: Reads = several({
  count: (given) => attributesIn(given).length,
  description:
    "The name of each attribute of the call, in order (jira-service-management::assets::object-type-find-all-attributes).",
  of: ["body.attributes.objectTypeAttributeId"],
  read: (given, site) =>
    attributesOf(site, given).pipe(
      Effect.map((attributes) =>
        all(
          attributesIn(given).map(({ id }) =>
            known(attributes.find((each) => each.id === id)?.name)
          )
        )
      )
    ),
});

// Atlassian's kinds of attribute: https://developer.atlassian.com/cloud/assets/rest/api-group-objecttypeattribute/
const PLAIN = 0;
const OBJECT = 1;
const USER = 2;
const GROUP = 4;
const STATUS = 7;
const UNSAID = -1;

/** What one value of an attribute of the kind `type` reads as; undefined for a kind with bare ids. */
const readsAs = (
  site: Site,
  given: Given,
  type: number | null | undefined,
  value: string
): Effect.Effect<string | undefined, Fails, Needs> => {
  switch (type ?? UNSAID) {
    // A group is given by its name.
    case GROUP:
    case PLAIN: {
      return Effect.succeed(value);
    }
    case OBJECT: {
      return site
        .send({
          body: { qlQuery: `Key = "${value.replaceAll(/["\\]/gu, "")}"` },
          method: "POST",
          params: { workspace: idAt(given, "workspaceId") },
          path: `${ASSETS}/object/aql`,
          query: { includeAttributes: "false", maxResults: "2" },
          reads: true,
        })
        .pipe(
          service.as(Schema.Struct({ values: Schema.Array(Found) })),
          Effect.map(({ values }) =>
            known(values.find(({ objectKey }) => objectKey === value)?.label)
          )
        );
    }
    case USER: {
      return people([value], site).pipe(Effect.map((found) => found?.[0]));
    }
    case STATUS: {
      return at(site, given, "/config/statustype/{id}", value).pipe(
        service.as(Schema.Struct({ name: text })),
        Effect.map(({ name }) => known(name))
      );
    }
    default: {
      return Effect.succeed(undefined);
    }
  }
};

export const valueNames: Reads = several({
  count: (given) => attributesIn(given).flatMap(({ values }) => values).length,
  description:
    "What each value of the call reads as, in order: the value itself for a text, a number, a date or a group; for another object its label, for a person their name, for a status its name.",
  of: [],
  read: (given, site) =>
    Effect.gen(function* valuesRead() {
      const attributes = yield* attributesOf(site, given);
      return all(
        yield* Effect.forEach(
          attributesIn(given).flatMap(({ id, values }) =>
            values.map((value) => ({
              type: attributes.find((each) => each.id === id)?.type,
              value,
            }))
          ),
          ({ type, value }) => readsAs(site, given, type, value)
        )
      );
    }),
});

const left = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
/** A value as Assets answers it: a text, or what it stands for, each in a place of its own. */
const Value = Schema.Struct({
  displayValue: text,
  group: left(Schema.Struct({ name: text })),
  referencedObject: left(Schema.Struct({ objectKey: text })),
  status: left(Schema.Struct({ id: text })),
  user: left(Schema.Struct({ key: text })),
  value: text,
});
export const HeldObject = Schema.Struct({
  attributes: Schema.Array(
    Schema.Struct({
      objectAttributeValues: left(Schema.Array(Value)),
      objectTypeAttributeId: text,
    })
  ),
});

/** A value in the shape that sets it back. */
export const settableAs = ({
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

const shownAs = ({ displayValue, value }: typeof Value.Type) =>
  known(displayValue ?? value);

/**
 * The values an attribute that holds several, or is emptied, has now and loses. One value in place
 * of one other is an ordinary change, and comes back as `before`.
 */
export const valuesDropped: Reads = droppedOf(
  ["body.attributes"],
  "Each value that an attribute of the call which holds several now, or is emptied, no longer has after this, by the attribute's name and the value as Assets shows it (displayValue), as in: Owner: Ada Lovelace; with the last six characters of its id or key, or all of a short one, where another value there or in the call reads the same, as in: Owner: Ada Lovelace (id …7d4ef5).",
  (given, site) =>
    Effect.gen(function* readsDropped() {
      const kinds = yield* attributesOf(site, given);
      const held = yield* at(
        site,
        given,
        "/object/{id}",
        idAt(given, "id")
      ).pipe(service.as(HeldObject));
      return all(
        attributesIn(given).flatMap(({ id, values }) => {
          const now =
            held.attributes.find((each) => each.objectTypeAttributeId === id)
              ?.objectAttributeValues ?? [];
          const called = known(kinds.find((each) => each.id === id)?.name);
          return now.length > 1 || values.length === 0
            ? now
                .filter(
                  (each) => !values.includes(settableAs(each).value ?? "")
                )
                .map((each) => {
                  const own = settableAs(each).value ?? "";
                  const said = shownAs(each);
                  const isShared =
                    now.filter((other) => shownAs(other) === said).length > 1 ||
                    textsAt(given, "names", "values").includes(said ?? "");
                  return all([
                    called,
                    isShared && said !== undefined && own !== said
                      ? `${said} (id ${shownId(own)})`
                      : said,
                  ])?.join(": ");
                })
            : [];
        })
      );
    })
);
