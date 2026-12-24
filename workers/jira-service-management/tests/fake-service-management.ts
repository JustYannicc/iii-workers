// A stand-in for Jira Service Management Cloud's REST API (/rest/servicedeskapi) under
// api.atlassian.com, from Atlassian's published shapes: service desks, request types and their
// fields, customer requests, comments, transitions, approvals, participants, queues, SLAs,
// organisations, temporary attachments, Assets' AQL search and objects, and the Operations API's
// on-calls, kept in memory. Tests use it
// through a stand-in for connect; stand-in.ts serves it over HTTP for a proof on an engine.
import type { Answer, Request } from "atlassian/stand-in";
import { Option, Schema } from "effect";

/** A file as Service Management keeps it: its name, type and bytes as base64. */
interface Upload {
  readonly name: string;
  readonly type: string;
  readonly base64: string;
}

interface StoredRequest {
  readonly issueId: string;
  readonly issueKey: string;
  readonly requestTypeId: string;
  readonly serviceDeskId: string;
  readonly fields: Record<string, unknown>;
  status: string;
  category: string;
  readonly comments: { id: string; body: string; public: boolean }[];
  approval: "pending" | "approved" | "declined";
  readonly participants: string[];
  readonly attachments: Upload[];
}

const ME = { accountId: "u-1", displayName: "Ada Example" };
const AT = { iso8601: "2026-12-08T10:00:00+0000" };
const DESKS = [
  { id: "1", projectId: "10010", projectKey: "HELP", projectName: "Help desk" },
];
const TYPES = [
  { description: "Something is broken.", id: "11", name: "Report a problem" },
  { description: "", id: "12", name: "Ask a question" },
];
const FIELDS = [
  {
    fieldId: "summary",
    jiraSchema: { type: "string" },
    name: "Summary",
    required: true,
    validValues: [],
  },
  {
    fieldId: "priority",
    jiraSchema: { type: "priority" },
    name: "Priority",
    required: false,
    validValues: [{ label: "High", value: "2" }],
  },
  {
    fieldId: "labels",
    jiraSchema: { items: "string", type: "array" },
    name: "Labels",
    required: false,
  },
];
const TRANSITIONS = [{ id: "761", name: "Resolve this issue" }];
const QUEUES = [
  { id: "5", issueCount: 1, jql: "resolution = EMPTY", name: "All open" },
];
const SLAS = [
  {
    completedCycles: [],
    id: "1",
    name: "Time to first response",
    ongoingCycle: { breached: false, remainingTime: { friendly: "3h" } },
  },
];
const ASSETS = [
  {
    id: "88",
    label: "Ada's laptop",
    objectKey: "ITSM-88",
    objectType: { name: "Laptop" },
    // As Atlassian's examples show it: the avatar's media token reads the image by itself.
    avatar: {
      mediaClientConfig: {
        clientId: "media-client",
        fileId: "file-1",
        mediaBaseUrl: "https://media.example.com",
        mediaJwtToken: "media-jwt-1",
      },
      objectId: "88",
    },
  },
];

const ok = (body: unknown, status = 200): Answer => ({ body, status });
const refused = (status: number, message: string): Answer => ({
  body: {
    errorMessage: message,
    i18nErrorMessage: { i18nKey: "x", parameters: [] },
  },
  status,
});
const paged = <A>(
  items: readonly A[],
  query: Readonly<Record<string, string>> | undefined
) => {
  const start = Number(query?.start ?? "0");
  const limit = Number(query?.limit ?? "50");
  const values = items.slice(start, start + limit);
  return {
    isLastPage: start + limit >= items.length,
    limit,
    size: values.length,
    start,
    values,
  };
};

const CreateBody = Schema.Struct({
  raiseOnBehalfOf: Schema.optionalKey(Schema.String),
  requestFieldValues: Schema.Record(Schema.String, Schema.Unknown),
  requestTypeId: Schema.String,
  serviceDeskId: Schema.String,
});
const CommentBody = Schema.Struct({
  body: Schema.String,
  public: Schema.Boolean,
});
const TransitionBody = Schema.Struct({
  additionalComment: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
  id: Schema.String,
});
const ParticipantsBody = Schema.Struct({
  accountIds: Schema.Array(Schema.String),
});
const AttachBody = Schema.Struct({
  public: Schema.optionalKey(Schema.Boolean),
  temporaryAttachmentIds: Schema.Array(Schema.String),
});
const UploadBody = Schema.Struct({
  body_base64: Schema.String,
  content_type: Schema.String,
});
const PART =
  /Content-Disposition: form-data; name="file"; filename="(?<name>[^"]*)"\r\nContent-Type: (?<type>[^\r]*)\r\n\r\n(?<content>[\s\S]*?)\r\n--/gu;
/** The files of a multipart body, as Atlassian reads them. */
const partsOf = (bytes: Buffer): Upload[] =>
  [...bytes.toString("latin1").matchAll(PART)].map((match) => ({
    base64: Buffer.from(match.groups?.content ?? "", "latin1").toString(
      "base64"
    ),
    name: match.groups?.name ?? "",
    type: match.groups?.type ?? "",
  }));
const DecisionBody = Schema.Struct({
  decision: Schema.Literals(["approve", "decline"]),
});
const decode = <A>(schema: Schema.Codec<A, unknown>, body: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(body));

export interface FakeServiceManagement {
  readonly answer: (request: Request) => Answer;
  readonly requests: Map<string, StoredRequest>;
  readonly organizations: Map<string, string>;
}

/** What the Operations API answers to a GET of these paths. */
const OPS_ANSWERS: Readonly<Record<string, unknown>> = {
  "/jsm/ops/api/cloud-1/v1/alerts/al-1": {
    id: "al-1",
    message: "Disk full",
    tinyId: "17",
  },
  // An alert attachment: a temporary URL that reads the file by itself; connect withholds it.
  "/jsm/ops/api/cloud-1/v1/alerts/al-1/attachments/at-1": {
    url: "https://files.example.com/at-1?signature=signed-1",
  },
  // A webhook integration, with the URL and headers it sends; connect withholds them.
  "/jsm/ops/api/cloud-1/v1/integrations/int-1": {
    enabled: true,
    id: "int-1",
    name: "Deploys",
    type: "Webhook",
    typeSpecificProperties: {
      addAlertDetails: true,
      headers: { Authorization: "Bearer hook-secret-1" },
      url: "https://hooks.example.com/deploys",
    },
  },
  // A JEC channel, answered with its apiKey as Atlassian does; connect withholds it.
  "/jsm/ops/api/cloud-1/v1/jec/channels/ch-1": {
    apiKey: "jec-key-1",
    id: "ch-1",
    name: "Datacenter",
  },
  "/jsm/ops/api/cloud-1/v1/schedules/sch-1/on-calls": {
    data: {
      onCallParticipants: [{ id: "u-1", name: "Ada Example", type: "user" }],
    },
  },
};

/** Assets (an object by id, AQL) and the Operations API: outside /rest/servicedeskapi. */
const outsideServiceDesk = (asked: Request): Answer | undefined => {
  // Assets: one object by id.
  const object =
    /^\/ex\/jira\/cloud-1\/jsm\/assets\/workspace\/ws-1\/v1\/object\/(?<id>[0-9]+)$/u.exec(
      asked.path
    )?.groups?.id;
  if (asked.method === "GET" && object !== undefined) {
    const found = ASSETS.find((each) => each.id === object);
    return found === undefined
      ? refused(404, "No such object.")
      : ok({ ...found, attributes: [] });
  }
  // Jira's own look-up of a person.
  if (asked.path === "/ex/jira/cloud-1/rest/api/3/user") {
    return ok({ displayName: "Customer Two" });
  }
  // The Operations API, under api.atlassian.com with the site's cloud id in the path.
  const fixed = asked.method === "GET" ? OPS_ANSWERS[asked.path] : undefined;
  if (fixed !== undefined) {
    return ok(fixed);
  }
  if (
    asked.method === "POST" &&
    asked.path === "/ex/jira/cloud-1/jsm/assets/workspace/ws-1/v1/object/aql"
  ) {
    const start = Number(asked.query?.startAt ?? "0");
    return ok({
      isLast: true,
      maxResults: Number(asked.query?.maxResults ?? "25"),
      startAt: start,
      total: ASSETS.length,
      values: ASSETS.slice(start),
    });
  }
  // An alert's attachment, uploaded as multipart.
  if (
    asked.method === "POST" &&
    asked.path === "/jsm/ops/api/cloud-1/v1/alerts/al-1/attachments"
  ) {
    const sent = decode(UploadBody, asked);
    return sent?.content_type.startsWith("multipart/form-data") === true
      ? ok({ result: "Attachment added", took: 0.1 })
      : refused(415, "Expected a multipart upload.");
  }
  return undefined;
};

export const fakeServiceManagement = (): FakeServiceManagement => {
  const requests = new Map<string, StoredRequest>();
  const organizations = new Map<string, string>();
  const temporary = new Map<string, Upload>();
  let next = 1;
  let nextComment = 500;
  const raise = (requestTypeId: string, fields: Record<string, unknown>) => {
    const stored: StoredRequest = {
      approval: "pending",
      attachments: [],
      category: "NEW",
      comments: [],
      fields,
      issueId: String(20_000 + next),
      issueKey: `HELP-${next}`,
      participants: [],
      requestTypeId,
      serviceDeskId: "1",
      status: "Waiting for support",
    };
    next += 1;
    requests.set(stored.issueKey, stored);
    requests.set(stored.issueId, stored);
    return stored;
  };
  raise("11", {
    description: "The printer is on fire.",
    summary: "Printer broken",
  });

  const view = (request: StoredRequest) => ({
    _links: {
      web: `https://example.atlassian.net/servicedesk/customer/portal/1/${request.issueKey}`,
    },
    createdDate: AT,
    currentStatus: {
      status: request.status,
      statusCategory: request.category,
      statusDate: AT,
    },
    issueId: request.issueId,
    issueKey: request.issueKey,
    reporter: ME,
    requestFieldValues: Object.entries(request.fields).map(
      ([fieldId, value]) => ({
        fieldId,
        label: fieldId === "summary" ? "What do you need?" : fieldId,
        value,
      })
    ),
    requestTypeId: request.requestTypeId,
    serviceDeskId: request.serviceDeskId,
  });
  const approvalOf = (request: StoredRequest) => ({
    canAnswerApproval: request.approval === "pending",
    finalDecision: request.approval,
    id: "3",
    name: "Manager approval",
  });
  const all = () => [...new Set(requests.values())];

  const onRequest =
    (
      route: (
        request: StoredRequest,
        asked: Request,
        groups: Readonly<Record<string, string>>
      ) => Answer
    ) =>
    (asked: Request, groups: Readonly<Record<string, string>>) => {
      const found = requests.get(groups.key ?? "");
      return found === undefined
        ? refused(404, "The request does not exist.")
        : route(found, asked, groups);
    };

  const routes: readonly (readonly [
    string,
    RegExp,
    (asked: Request, groups: Readonly<Record<string, string>>) => Answer,
  ])[] = [
    ["GET", /^\/servicedesk$/u, ({ query }) => ok(paged(DESKS, query))],
    ["GET", /^\/servicedesk\/1$/u, () => ok(DESKS[0])],
    [
      "GET",
      /^\/servicedesk\/1\/requesttype\/(?<type>\d+)$/u,
      (_asked, { type }) => {
        const found = TYPES.find(({ id }) => id === type);
        return found === undefined
          ? refused(404, "The request type does not exist.")
          : ok(found);
      },
    ],
    [
      "GET",
      /^\/servicedesk\/1\/requesttype$/u,
      ({ query }) =>
        ok(
          paged(
            TYPES.filter(
              (type) =>
                query?.searchQuery === undefined ||
                type.name
                  .toLowerCase()
                  .includes(query.searchQuery.toLowerCase())
            ),
            query
          )
        ),
    ],
    [
      "GET",
      /^\/servicedesk\/1\/requesttype\/1[12]\/field$/u,
      () =>
        ok({
          canAddRequestParticipants: true,
          canRaiseOnBehalfOf: true,
          requestTypeFields: FIELDS,
        }),
    ],
    [
      "GET",
      /^\/request$/u,
      ({ query }) =>
        ok(
          paged(
            all()
              .filter(
                (request) =>
                  query?.requestStatus !== "CLOSED_REQUESTS" ||
                  request.category === "DONE"
              )
              .map(view),
            query
          )
        ),
    ],
    [
      "POST",
      /^\/request$/u,
      ({ body }) => {
        const ask = decode(CreateBody, body);
        if (
          ask === undefined ||
          typeof ask.requestFieldValues.summary !== "string"
        ) {
          return refused(400, "Summary is required.");
        }
        if (!TYPES.some((type) => type.id === ask.requestTypeId)) {
          return refused(400, "The request type does not exist.");
        }
        return ok(view(raise(ask.requestTypeId, ask.requestFieldValues)), 201);
      },
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)$/u,
      onRequest((request) => ok(view(request))),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/comment$/u,
      onRequest((request, { query }) =>
        ok(
          paged(
            request.comments
              .filter(
                (comment) => query?.internal !== "false" || comment.public
              )
              .map((comment) => ({ ...comment, author: ME, created: AT })),
            query
          )
        )
      ),
    ],
    [
      "POST",
      /^\/request\/(?<key>[^/]+)\/comment$/u,
      onRequest((request, { body }) => {
        const ask = decode(CommentBody, body);
        if (ask === undefined) {
          return refused(400, "A comment needs a body.");
        }
        const comment = {
          body: ask.body,
          id: String(nextComment),
          public: ask.public,
        };
        nextComment += 1;
        request.comments.push(comment);
        return ok({ ...comment, author: ME, created: AT }, 201);
      }),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/transition$/u,
      onRequest((_, { query }) => ok(paged(TRANSITIONS, query))),
    ],
    [
      "POST",
      /^\/request\/(?<key>[^/]+)\/transition$/u,
      onRequest((request, { body }) => {
        const ask = decode(TransitionBody, body);
        if (
          ask === undefined ||
          !TRANSITIONS.some((each) => each.id === ask.id)
        ) {
          return refused(400, "The transition is not valid now.");
        }
        Object.assign(request, { category: "DONE", status: "Resolved" });
        if (ask.additionalComment !== undefined) {
          request.comments.push({
            body: ask.additionalComment.body,
            id: String(nextComment),
            public: true,
          });
          nextComment += 1;
        }
        return { body: null, status: 204 };
      }),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/approval$/u,
      onRequest((request, { query }) =>
        ok(paged([approvalOf(request)], query))
      ),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/approval\/3$/u,
      onRequest((request) => ok(approvalOf(request))),
    ],
    [
      "POST",
      /^\/request\/(?<key>[^/]+)\/approval\/3$/u,
      onRequest((request, { body }) => {
        const ask = decode(DecisionBody, body);
        if (ask === undefined || request.approval !== "pending") {
          return refused(400, "The approval cannot be answered.");
        }
        request.approval = ask.decision === "approve" ? "approved" : "declined";
        return ok(approvalOf(request));
      }),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/attachment\/(?<id>[0-9]+)(?:\/thumbnail)?$/u,
      onRequest((request, { path }, { id }) => {
        const file = request.attachments[Number(id) - 1];
        const thumbnail = path.endsWith("/thumbnail");
        if (file === undefined) {
          return refused(404, "The attachment does not exist.");
        }
        return {
          body: thumbnail
            ? Buffer.from("thumbnail").toString("base64")
            : file.base64,
          content_type: thumbnail ? "image/png" : file.type,
          status: 200,
        };
      }),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/participant$/u,
      onRequest((request, { query }) =>
        ok(
          paged(
            request.participants.map((accountId) => ({ accountId })),
            query
          )
        )
      ),
    ],
    [
      "POST",
      /^\/request\/(?<key>[^/]+)\/participant$/u,
      onRequest((request, { body, query }) => {
        const ask = decode(ParticipantsBody, body);
        if (ask === undefined) {
          return refused(400, "accountIds is required.");
        }
        request.participants.push(...ask.accountIds);
        return ok(
          paged(
            request.participants.map((accountId) => ({ accountId })),
            query
          )
        );
      }),
    ],
    [
      "GET",
      /^\/request\/(?<key>[^/]+)\/sla$/u,
      onRequest((_, { query }) => ok(paged(SLAS, query))),
    ],
    [
      "POST",
      /^\/request\/(?<key>[^/]+)\/attachment$/u,
      onRequest((request, { body }) => {
        const ask = decode(AttachBody, body);
        if (
          ask === undefined ||
          !ask.temporaryAttachmentIds.every((id) => temporary.has(id))
        ) {
          return refused(400, "Unknown temporary attachment.");
        }
        const files = ask.temporaryAttachmentIds.flatMap((id) => {
          const file = temporary.get(id);
          return file === undefined ? [] : [file];
        });
        request.attachments.push(...files);
        return ok(
          {
            attachments: {
              values: files.map((file) => ({ filename: file.name })),
            },
          },
          201
        );
      }),
    ],
    [
      "POST",
      /^\/servicedesk\/1\/attachTemporaryFile$/u,
      (asked) => {
        // The upload as connect sends it: multipart bytes, a part per file.
        const sent = decode(UploadBody, asked);
        if (sent === undefined || !sent.content_type.startsWith("multipart/")) {
          return refused(415, "Expected a multipart upload.");
        }
        const parts = partsOf(Buffer.from(sent.body_base64, "base64"));
        const made = parts.map((part) => {
          const id = `temp-${temporary.size + 1}`;
          temporary.set(id, part);
          return { fileName: part.name, temporaryAttachmentId: id };
        });
        return ok({ temporaryAttachments: made }, 201);
      },
    ],
    [
      "GET",
      /^\/servicedesk\/1\/queue$/u,
      ({ query }) => ok(paged(QUEUES, query)),
    ],
    [
      "GET",
      /^\/servicedesk\/1\/queue\/5\/issue$/u,
      ({ query }) =>
        ok(
          paged(
            all()
              .filter((request) => request.category !== "DONE")
              .map((request) => ({
                fields: { summary: request.fields.summary },
                id: request.issueId,
                key: request.issueKey,
              })),
            query
          )
        ),
    ],
    [
      "POST",
      /^\/organization$/u,
      ({ body }) => {
        const name = decode(Schema.Struct({ name: Schema.String }), body)?.name;
        if (name === undefined) {
          return refused(400, "name is required.");
        }
        const id = String(organizations.size + 1);
        organizations.set(id, name);
        return ok({ id, name }, 201);
      },
    ],
    [
      "GET",
      /^\/assets\/workspace$/u,
      ({ query }) => ok(paged([{ workspaceId: "ws-1" }], query)),
    ],
  ];

  const answer = (asked: Request): Answer => {
    if (asked.path === "/oauth/token/accessible-resources") {
      return ok([
        {
          avatarUrl: "",
          id: "cloud-1",
          name: "example",
          scopes: ["read:servicedesk-request", "write:servicedesk-request"],
          url: "https://example.atlassian.net",
        },
        // A site the account reaches with Jira alone: not a Service Management site.
        {
          avatarUrl: "",
          id: "cloud-2",
          name: "jira-only",
          scopes: ["read:jira-work", "write:jira-work"],
          url: "https://jira-only.atlassian.net",
        },
      ]);
    }
    const other = outsideServiceDesk(asked);
    if (other !== undefined) {
      return other;
    }
    const rest =
      /^\/ex\/jira\/cloud-1\/rest\/servicedeskapi(?<rest>\/.*)$/u.exec(
        asked.path
      )?.groups?.rest;
    for (const [method, pattern, route] of routes) {
      const match = rest === undefined ? null : pattern.exec(rest);
      if (method === asked.method && match !== null) {
        return route(asked, match.groups ?? {});
      }
    }
    return refused(404, `No route for ${asked.method} ${asked.path}`);
  };

  return { answer, organizations, requests };
};
