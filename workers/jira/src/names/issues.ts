// What an issue and what hangs on it are called at Jira now: its title, its subtasks, its fields,
// a comment, a logged time, a file, a link, the status a transition leads to.
import { fromAdf, one, several, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { transitionsCalled } from "../transition.ts";
import {
  CUSTOMER,
  EVERYONE,
  INTERNAL,
  internalToo,
  readBy,
  Visibility,
} from "../visibility.ts";
import { readComment } from "./comments.ts";
import {
  Named,
  Whose,
  all,
  has,
  idAt,
  issueOf,
  known,
  path,
  text,
} from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

const Titled = Schema.Struct({
  fields: Schema.optionalKey(Schema.Struct({ summary: text })),
});

const titleOf = (at: Site, issue: string) =>
  at
    .send({
      method: "GET",
      params: { issue },
      path: `${API}/issue/{issue}`,
      query: { fields: "summary" },
    })
    .pipe(
      service.as(Titled),
      Effect.map(({ fields }) => known(fields?.summary))
    );

/** The title of the issue whose id or key stands in `field`. */
export const issueTitle = (field = "issueIdOrKey"): Reads =>
  one({
    description: "The issue's title.",
    of: [field],
    read: (given, at) => titleOf(at, idAt(given, field)),
    when: has(field),
  });

/** The title of the issue others are put under, when the call names one. */
export const parentTitle = (
  parent: (given: Given) => string | undefined
): Reads =>
  one({
    description: "The title of the issue they are put under.",
    of: [],
    read: (given, at) => titleOf(at, parent(given) ?? ""),
    when: (given) => parent(given) !== undefined,
  });

/** The titles of the issues `issues` finds in a call, in that order. */
export const titlesOf = (issues: (given: Given) => readonly string[]): Reads =>
  several({
    count: (given) => issues(given).length,
    description: "The issues' titles, in the order of the call.",
    of: [],
    read: (given, at) =>
      Effect.forEach(issues(given), (issue) => titleOf(at, issue)).pipe(
        Effect.map(all)
      ),
  });

/** The titles of the issues listed in `field`, in that order. */
export const issueTitles = (field = "body.issues"): Reads => ({
  ...titlesOf((given) => textsAt(given, ...path(field))),
  of: [field],
});

const subtasksOf = (at: Site, issue: string) =>
  at
    .send({
      method: "GET",
      params: { issue },
      path: `${API}/issue/{issue}`,
      query: { fields: "subtasks" },
    })
    .pipe(
      service.as(
        Schema.Struct({
          fields: Schema.optionalKey(
            Schema.Struct({
              subtasks: Schema.optionalKey(
                Schema.NullOr(Schema.Array(Schema.Struct({ key: text })))
              ),
            })
          ),
        })
      ),
      Effect.map(({ fields }) => {
        const found = fields?.subtasks ?? undefined;
        return found && all(found.map(({ key }) => known(key)));
      })
    );

/** The keys of an issue's subtasks now, for a call that deletes them with it. */
export const subtasks: Reads = several({
  description:
    "The keys of its subtasks, which are deleted too; an empty list when it has none.",
  of: [],
  read: (given, at) => subtasksOf(at, issueOf(given)),
});

/** The same of all the issues in `field`, but for those the call names itself. */
export const subtasksOfAll = (field: string): Reads =>
  several({
    description:
      "The keys of all their subtasks, which go with them, but for those the call lists itself; left out when they have none.",
    of: [],
    read: (given, at) => {
      const issues = textsAt(given, ...path(field));
      return Effect.all(issues.map((issue) => subtasksOf(at, issue))).pipe(
        Effect.map((found) =>
          found.some((each) => each === undefined)
            ? undefined
            : found
                .flatMap((each) => each ?? [])
                .filter((key) => !issues.includes(key))
        )
      );
    },
  });

/** What each of these fields is called, in that order; undefined for one Jira does not say. */
export const fieldsCalled = (ids: readonly string[], at: Site) =>
  at.send({ method: "GET", path: `${API}/field` }).pipe(
    service.as(Schema.Array(Schema.Struct({ id: text, name: text }))),
    Effect.map((fields) =>
      ids.map((id) => known(fields.find((field) => field.id === id)?.name))
    )
  );
/** The names of the custom fields in `ids`, in that order. */
export const fieldNames = (ids: (given: Given) => readonly string[]): Reads =>
  several({
    count: (given) => ids(given).length,
    description:
      "What each custom field of the call (customfield_10023) is called, in the order they stand in it; left out when it has none.",
    of: [],
    read: (given, at) => fieldsCalled(ids(given), at).pipe(Effect.map(all)),
  });

/**
 * Whether the customer reads what is said on an issue, by the type of its project. Atlassian names
 * others besides these, such as customer_service, and does not say who reads a comment there.
 */
export const CUSTOMER_READS = new Map([
  ["business", false],
  ["product_discovery", false],
  ["service_desk", true],
  ["software", false],
]);

/** Whether an issue is a service desk's request; undefined when Jira does not say, or names a type nobody knows. */
export const isRequest = (at: Site, issue: string) =>
  Effect.gen(function* isRequestOf() {
    const { fields } = yield* at
      .send({
        method: "GET",
        params: { issue },
        path: `${API}/issue/{issue}`,
        query: { fields: "project" },
      })
      .pipe(
        service.as(
          Schema.Struct({
            fields: Schema.optionalKey(
              Schema.Struct({
                project: Schema.optionalKey(
                  Schema.NullOr(Schema.Struct({ id: text }))
                ),
              })
            ),
          })
        )
      );
    const project = known(fields?.project?.id);
    if (project === undefined) {
      return;
    }
    const { projectTypeKey } = yield* at
      .send({
        method: "GET",
        params: { project },
        path: `${API}/project/{project}`,
      })
      .pipe(service.as(Schema.Struct({ projectTypeKey: text })));
    return CUSTOMER_READS.get(known(projectTypeKey) ?? "");
  });

/** What makes a public or an internal comment on a request, and says which itself. */
const ON_A_REQUEST = "jira-service-management::comments::create";

/** Who reads a new comment; undefined when Jira does not say what it is made on. */
export const newReaders = (request: boolean | undefined) => {
  if (request === undefined) {
    return;
  }
  return request ? CUSTOMER : EVERYONE;
};

/** Who reads a comment made on the issue `issue` finds in a call, when it makes one. */
export const commentReadBy = (
  issue: (given: Given) => string = issueOf,
  when?: (given: Given) => boolean
): Reads =>
  one({
    description: `Who will read the comment: "${EVERYONE}"; or "${CUSTOMER}", in a project of the type service_desk (jira::projects::list). A type besides software, business, product_discovery and service_desk is refused: nothing says who reads a comment there.`,
    instead: ON_A_REQUEST,
    of: [],
    read: (given, at) =>
      isRequest(at, issue(given)).pipe(Effect.map(newReaders)),
    when,
  });

/** The same for a comment whose call can say `internal` instead, as it has to on a request. */
export const newCommentReadBy: Reads = one({
  description: `Who will read the comment: "${EVERYONE}". Left out on a service desk's request, in a project of the type service_desk (jira::projects::list), where internal says it. A type besides software, business, product_discovery and service_desk is refused: nothing says who reads a comment there.`,
  instead: ON_A_REQUEST,
  of: [],
  read: (given, at) =>
    isRequest(at, issueOf(given)).pipe(Effect.map(newReaders)),
  when: (given) => valueAt(given, "internal") === undefined,
});

/** Whose a comment is, and what it says now: what a change or a deletion takes away. */
export const commentAuthor: Reads = one({
  description: "Who wrote the comment, by their name at Jira.",
  of: [],
  read: (given, at) =>
    readComment(given, at).pipe(
      Effect.map(({ author }) => known(author?.displayName))
    ),
});

export const commentText: Reads = one({
  description:
    "What the comment says now, whole, as jira::comments::list reads it.",
  of: ["id"],
  read: (given, at) =>
    readComment(given, at).pipe(Effect.map(({ body }) => known(fromAdf(body)))),
});

/** Who reads a comment that is there, by whether it is on a service desk's request; undefined when nobody can say. */
export const readersNow = (
  {
    jsdPublic,
    visibility,
  }: Pick<
    Effect.Success<ReturnType<typeof readComment>>,
    "jsdPublic" | "visibility"
  >,
  request: boolean | undefined
) => {
  const readers = readBy(visibility);
  if (request === undefined || !request) {
    return request === undefined ? undefined : readers;
  }
  if (jsdPublic === false) {
    return readers === undefined || readers === EVERYONE
      ? readers && INTERNAL
      : internalToo(readers);
  }
  // Nothing says whether a customer reads one that is public and kept to a role.
  return jsdPublic === true && readers === EVERYONE ? CUSTOMER : undefined;
};

/** Who may read a comment or a logged time now. */
const SEEN_BY = `Who may read it now: "${EVERYONE}"; or, when its visibility says so, the role or the group, as in: the role Developers.`;
export const commentSeenBy: Reads = one({
  description: `${SEEN_BY} In a project of the type service_desk (jira::projects::list): "${CUSTOMER}", or "${INTERNAL}" when jsdPublic of jira::api::get-comment is false, which one kept to a role or a group has behind it, as in: ${internalToo("the role Developers")}. A type besides software, business, product_discovery and service_desk is refused. A service desk's comment that is public and kept to a role, and one kept to a group Jira names only by its id, are changed in Jira.`,
  instead: "the person, in Jira",
  of: [],
  read: (given, at) =>
    Effect.gen(function* commentSeenByNow() {
      const comment = yield* readComment(given, at);
      return readersNow(comment, yield* isRequest(at, issueOf(given)));
    }),
});

const Work = Schema.Struct({
  author: Whose,
  timeSpent: text,
  visibility: Visibility,
});

const said = ({ author, timeSpent }: typeof Work.Type) => {
  const who = known(author?.displayName);
  const long = known(timeSpent);
  return who === undefined || long === undefined
    ? undefined
    : `${long} by ${who}`;
};

const askWork = (given: Given, at: Site, worklog: string) =>
  at
    .send({
      method: "GET",
      params: { issue: issueOf(given), worklog },
      path: `${API}/issue/{issue}/worklog/{worklog}`,
    })
    .pipe(service.as(Work));
const readWork = (given: Given, at: Site, worklog: string) =>
  askWork(given, at, worklog).pipe(Effect.map(said));
export const workSeenBy: Reads = one({
  description: SEEN_BY,
  of: [],
  read: (given, at) =>
    askWork(given, at, idAt(given, "id")).pipe(
      Effect.map(({ visibility }) => readBy(visibility))
    ),
});

/** A logged time as it is now: `1h 30m by Ada Lovelace`. */
export const workNow: Reads = one({
  description:
    "The logged time now and whose it is, as in: 1h 30m by Ada Lovelace.",
  of: [],
  read: (given, at) => readWork(given, at, idAt(given, "id")),
});

export const worksNow: Reads = several({
  count: (given) => textsAt(given, "body", "ids").length,
  description:
    "Each logged time and whose it is, in the order of the call, as in: 1h 30m by Ada Lovelace.",
  of: [],
  read: (given, at) =>
    Effect.forEach(textsAt(given, "body", "ids"), (id) =>
      readWork(given, at, id)
    ).pipe(Effect.map(all)),
});

export const fileName: Reads = one({
  description: "The attachment's file name.",
  of: ["id"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { attachment: idAt(given, "id") },
        path: `${API}/attachment/{attachment}`,
      })
      .pipe(
        service.as(Schema.Struct({ filename: text })),
        Effect.map(({ filename }) => known(filename))
      ),
});

/** The transitions an issue can take now, each with the status it moves to. */
export const transitionsOf = (at: Site, issue: string) =>
  at
    .send({
      method: "GET",
      params: { issue },
      path: `${API}/issue/{issue}/transitions`,
    })
    .pipe(
      service.as(
        Schema.Struct({
          transitions: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              name: Schema.String,
              to: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
            })
          ),
        })
      ),
      Effect.map(({ transitions }) =>
        transitions.map(({ id, name, to }) => ({
          id,
          name,
          to: to?.name ?? name,
        }))
      )
    );

/**
 * The transition a call takes and the status it leads to, both as Jira offers them now. Several can
 * lead to one status, so neither stands for the other, nor for the id: the line has all three.
 */
export const transitionNames = (
  wanted: (given: Given) => string,
  among = transitionsCalled
) => {
  const taken = (given: Given, at: Site) =>
    transitionsOf(at, issueOf(given)).pipe(
      Effect.map((offered) => {
        const [only, ...more] = among(offered, wanted(given));
        return more.length === 0 ? only : undefined;
      })
    );
  return {
    status: one<Site, Fails, Needs>({
      description:
        "The status the transition moves the issue to (jira::transitions::list).",
      of: [],
      read: (given, at) =>
        taken(given, at).pipe(Effect.map((found) => found?.to)),
    }),
    transition: one<Site, Fails, Needs>({
      description:
        "The transition's own name, such as Approve (jira::transitions::list).",
      of: [],
      read: (given, at) =>
        taken(given, at).pipe(Effect.map((found) => found?.name)),
    }),
  };
};

const Link = Schema.Struct({
  object: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ title: text, url: text }))
  ),
});

/** A web link as it is now: its title and where it leads. */
export const webLink = (field: "globalId" | "linkId"): Reads =>
  several({
    count: () => 2,
    description: "The web link's title now, then its address.",
    of: [field],
    read: (given, at) => {
      const issue = issueOf(given);
      const id = idAt(given, field);
      const found =
        field === "linkId"
          ? at.send({
              method: "GET",
              params: { issue, link: id },
              path: `${API}/issue/{issue}/remotelink/{link}`,
            })
          : at.send({
              method: "GET",
              params: { issue },
              path: `${API}/issue/{issue}/remotelink`,
              query: { globalId: id },
            });
      return found.pipe(
        service.as(Link),
        Effect.map(({ object }) =>
          all([known(object?.title), known(object?.url)])
        )
      );
    },
  });

/** An issue link as it is now, each issue with the side Atlassian calls it by. */
export const issueLink: Reads = one({
  description:
    "The link now: its type, then both issues with their sides, as in: Blocks, inward PROJ-1, outward PROJ-2.",
  of: ["linkId"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { link: idAt(given, "linkId") },
        path: `${API}/issueLink/{link}`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            inwardIssue: Schema.optionalKey(Schema.Struct({ key: text })),
            outwardIssue: Schema.optionalKey(Schema.Struct({ key: text })),
            type: Schema.optionalKey(Named),
          })
        ),
        Effect.map(({ inwardIssue, outwardIssue, type }) => {
          const inward = known(inwardIssue?.key);
          const outward = known(outwardIssue?.key);
          const kind = known(type?.name);
          return inward === undefined ||
            outward === undefined ||
            kind === undefined
            ? undefined
            : `${kind}, inward ${inward}, outward ${outward}`;
        })
      ),
});
