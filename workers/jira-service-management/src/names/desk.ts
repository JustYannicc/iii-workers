// What a request and what stands around it are called now: its summary, its desk and type, who
// raised it, a transition, an approval, the rating a customer gave, an organisation.
import { one, several, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { service } from "../service.ts";
import { choicesIn, customFieldsIn, plainFieldsIn } from "../shows/fields.ts";
import { DESK, JIRA } from "../site.ts";
import { all, has, idAt, known, named, text } from "./reads.ts";
import type { Reads, Site } from "./reads.ts";

const Request = Schema.Struct({
  reporter: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ displayName: text }))
  ),
  requestFieldValues: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          fieldId: text,
          value: Schema.optionalKey(Schema.Unknown),
        })
      )
    )
  ),
});

const requestAt = (at: Site, given: Given, field: string) =>
  at
    .send({
      method: "GET",
      params: { request: idAt(given, field) },
      path: `${DESK}/request/{request}`,
    })
    .pipe(service.as(Request));

/** The summary of the request whose id or key stands in `field`. */
export const requestSummary = (field = "issueIdOrKey"): Reads =>
  one({
    description:
      "The request's summary (jira-service-management::requests::get).",
    of: [field],
    read: (given, at) =>
      requestAt(at, given, field).pipe(
        Effect.map(({ requestFieldValues }) => {
          const said = (requestFieldValues ?? []).find(
            ({ fieldId }) => fieldId === "summary"
          )?.value;
          return Predicate.isString(said) ? said : undefined;
        })
      ),
  });

/** Who raised it, and hears of the answer. */
export const reporter = (field = "issueIdOrKey"): Reads =>
  one({
    description: "Who raised the request, by their name.",
    of: [],
    read: (given, at) =>
      requestAt(at, given, field).pipe(
        Effect.map((found) => known(found.reporter?.displayName))
      ),
  });

/** The transition a call takes, by its id; the line shows the id too. */
export const transitionName = (request: string, id: string): Reads =>
  one({
    description:
      "What the transition is called (jira-service-management::transitions::list).",
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { request: idAt(given, request) },
          path: `${DESK}/request/{request}/transition`,
        })
        .pipe(
          service.as(
            Schema.Struct({
              values: Schema.Array(Schema.Struct({ id: text, name: text })),
            })
          ),
          Effect.map(({ values }) =>
            known(values.find((each) => each.id === idAt(given, id))?.name)
          )
        ),
  });

/** An approval's own name; a request can have several of one name, so the line shows its id too. */
export const approvalName = (request: string, id: string): Reads =>
  named(
    "What the approval is called (jira-service-management::approvals::list).",
    [],
    (at, given) =>
      at.send({
        method: "GET",
        params: { approval: idAt(given, id), request: idAt(given, request) },
        path: `${DESK}/request/{request}/approval/{approval}`,
      })
  );

/** What the customer said of the request, as it is now. */
export const ratingNow: Reads = one({
  description:
    "The rating now, then the comment it came with, as in: 4 of 5, Quick help. Without a comment: 4 of 5.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { request: idAt(given, "requestIdOrKey") },
        path: `${DESK}/request/{request}/feedback`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            comment: Schema.optionalKey(
              Schema.NullOr(Schema.Struct({ body: text }))
            ),
            rating: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
          })
        ),
        Effect.map(({ comment, rating }) => {
          const said = comment?.body ?? "";
          return (rating ?? undefined) === undefined
            ? undefined
            : `${rating} of 5${said === "" ? "" : `, ${said}`}`;
        })
      ),
});

/** The desk whose id stands in `field`, by its project's name. */
export const deskName = (field = "serviceDeskId"): Reads =>
  one({
    description:
      "The service desk's name (jira-service-management::service-desks::list, project_name).",
    of: [field],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { desk: idAt(given, field) },
          path: `${DESK}/servicedesk/{desk}`,
        })
        .pipe(
          service.as(Schema.Struct({ projectName: text })),
          Effect.map(({ projectName }) => known(projectName))
        ),
  });

export const requestTypeName = (desk: string, type: string): Reads =>
  named(
    "The request type's name (jira-service-management::request-types::list).",
    [type],
    (at, given) =>
      at.send({
        method: "GET",
        params: { desk: idAt(given, desk), type: idAt(given, type) },
        path: `${DESK}/servicedesk/{desk}/requesttype/{type}`,
      })
  );

export const organizationName = (field: string): Reads =>
  named("The organisation's name.", [field], (at, given) =>
    at.send({
      method: "GET",
      params: { organization: idAt(given, field) },
      path: `${DESK}/organization/{organization}`,
    })
  );

/** The issue type a new request type makes, by its id at Jira. */
export const issueTypeName = (field: string): Reads =>
  named(
    "The name of the issue type its requests become.",
    [field],
    (at, given) =>
      at.send({
        method: "GET",
        params: { type: idAt(given, field) },
        path: `${JIRA}/issuetype/{type}`,
      }),
    has(field)
  );

interface Choice {
  readonly children?: readonly Choice[] | null | undefined;
  readonly label?: string | null | undefined;
  readonly value?: string | null | undefined;
}
const Choices: Schema.Codec<Choice, unknown> = Schema.Struct({
  children: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(Schema.suspend((): Schema.Codec<Choice, unknown> => Choices))
    )
  ),
  label: text,
  value: text,
});
const everyChoice = (choices: readonly Choice[]): readonly Choice[] =>
  choices.flatMap((choice) => [choice, ...everyChoice(choice.children ?? [])]);

/** What a request type asks for: each field with its name and the values it offers. */
const fieldsOf = (at: Site, desk: string, type: string) =>
  at
    .send({
      method: "GET",
      params: { desk, type },
      path: `${DESK}/servicedesk/{desk}/requesttype/{type}/field`,
    })
    .pipe(
      service.as(
        Schema.Struct({
          requestTypeFields: Schema.Array(
            Schema.Struct({
              fieldId: text,
              jiraSchema: Schema.optionalKey(
                Schema.NullOr(Schema.Struct({ items: text, type: text }))
              ),
              name: text,
              validValues: Schema.optionalKey(
                Schema.NullOr(Schema.Array(Choices))
              ),
            })
          ),
        })
      ),
      Effect.map(({ requestTypeFields }) => requestTypeFields)
    );

type Asked = Effect.Success<ReturnType<typeof fieldsOf>>[number];
const FREE = new Set(["date", "datetime", "number", "string"]);
/**
 * Whether a field holds what it is given as it stands: a text, a number, a date or labels. Of any
 * other kind, or where Atlassian lists values or says no kind, a plain text or number can be an id.
 */
const isFree = ({ jiraSchema, validValues }: Asked) =>
  (validValues ?? []).length === 0 &&
  (jiraSchema?.type === "array"
    ? jiraSchema.items === "string"
    : FREE.has(jiraSchema?.type ?? ""));

/** The names of what a call asks for by id: its custom fields, and the choices made in any. */
export const askedFor = (desk: string, type: string, fields: string) => {
  const at = (given: Given) => valueAt(given, ...fields.split("."));
  return {
    choices: several({
      count: (given: Given) => choicesIn(at(given)).length,
      description:
        "What each value the call gives by id is called, in order, such as High for { id: 2 } (jira-service-management::request-types::fields, valid_values); left out when it gives none.",
      of: [],
      read: (given: Given, site: Site) =>
        fieldsOf(site, idAt(given, desk), idAt(given, type)).pipe(
          Effect.map((known_) =>
            all(
              choicesIn(at(given)).map(({ field, id }) =>
                known(
                  everyChoice(
                    known_.find(({ fieldId }) => fieldId === field)
                      ?.validValues ?? []
                  ).find(({ value }) => value === id)?.label
                )
              )
            )
          )
        ),
    }),
    fields: several({
      count: (given: Given) => customFieldsIn(at(given)).length,
      description:
        "What each custom field of the call (customfield_10023) is called, in order (jira-service-management::request-types::fields); left out when it has none.",
      instead:
        "a choice goes as { id } or { value }, a person as { accountId }; a plain text or number only where Atlassian says that the field holds a text, a number, a date or labels, since elsewhere it can be an id the person cannot read",
      of: [],
      read: (given: Given, site: Site) =>
        fieldsOf(site, idAt(given, desk), idAt(given, type)).pipe(
          Effect.map((known_) =>
            all(
              customFieldsIn(at(given)).map((field) => {
                const asked = known_.find(({ fieldId }) => fieldId === field);
                return asked === undefined ||
                  (!isFree(asked) && plainFieldsIn(at(given)).includes(field))
                  ? undefined
                  : known(asked.name);
              })
            )
          )
        ),
    }),
  };
};
