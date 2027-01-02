// One issue of the fake Jira as a page reads it: with what its screens let this account change, what the
// account may do, the fields its transitions demand, and its web links.
import assert from "node:assert/strict";

import type { Answer, Request } from "atlassian/stand-in";
import { Schema } from "effect";
import { call } from "iii-effect";
import type { ClicksChange } from "item-pages/click";

import { readItem } from "../src/contracts.ts";
import { PERMISSIONS } from "../src/items/can.ts";
import type { Permission } from "../src/items/can.ts";
import { ok, worker } from "./worker.ts";

export const ID = "issue:example.atlassian.net/proj#proj-1";
export const TITLE = "Fix the roof";
type Fields = Readonly<Record<string, Schema.Json>>;
const fieldsIn = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

/** A transition as Jira lists it with its fields. */
export interface Transition {
  readonly fields?: Readonly<Record<string, Schema.Json>>;
  readonly id: string;
  readonly isAvailable?: boolean;
  readonly name: string;
  readonly to: string;
}
export const START: Transition = { id: "11", name: "Start", to: "In Progress" };
export const RESOLUTION = {
  allowedValues: [
    { id: "1", name: "Done" },
    { id: "2", name: "Won't Do" },
  ],
  hasDefaultValue: false,
  name: "Resolution",
  required: true,
  schema: { system: "resolution", type: "resolution" },
};
export const FINISH: Transition = {
  fields: { resolution: RESOLUTION },
  id: "21",
  name: "Finish",
  to: "Done",
};

export interface IssueOptions {
  /** Who calls; the agent harness unless given. */
  readonly caller?: string;
  /** The person lets their clicks in the console change things. */
  readonly clicks?: ClicksChange;
  readonly editable?: readonly string[];
  /** Of PROJ-1, over what the fake has. */
  readonly fields?: Fields;
  readonly instead?: (request: Request, rest: string) => Answer | undefined;
  readonly links?: readonly Schema.Json[];
  readonly may?: readonly Permission[];
  /** What Jira says of the kind of its project. */
  readonly project?: Schema.Json;
  readonly transitions?: readonly Transition[];
}

const answer = (body: Schema.Json): Answer => ({ body, status: 200 });
const EDITABLE = ["assignee", "description", "labels", "summary"];

export const theIssue = ({
  caller = "harness",
  clicks = "off",
  editable = EDITABLE,
  fields = {},
  instead,
  links = [],
  may = PERMISSIONS,
  project = { id: "10000", key: "PROJ", projectTypeKey: "software" },
  transitions = [START, FINISH],
}: IssueOptions = {}) => {
  const made = worker({
    caller,
    clicks,
    instead: (request, jira) => {
      const { rest = "" } =
        /\/rest\/api\/3(?<rest>\/.*)$/u.exec(request.path)?.groups ?? {};
      const own = instead?.(request, rest);
      if (own !== undefined || request.method !== "GET") {
        return own;
      }
      if (rest === "/mypermissions") {
        return answer({
          permissions: Object.fromEntries(
            PERMISSIONS.map((name) => [
              name,
              { havePermission: may.includes(name), key: name },
            ])
          ),
        });
      }
      if (/^\/project\/\d+$/u.test(rest)) {
        return answer(project);
      }
      if (rest.endsWith("/remotelink")) {
        return answer([...links]);
      }
      if (rest.endsWith("/transitions")) {
        return answer({
          transitions: transitions.map(({ fields: asked, to, ...each }) => ({
            ...each,
            ...(request.query?.expand === "transitions.fields" && {
              fields: asked ?? {},
            }),
            to: { name: to },
          })),
        });
      }
      if (request.query?.expand !== "editmeta") {
        return own;
      }
      const { body, status } = jira.answer(request);
      const editmeta = {
        fields: Object.fromEntries(editable.map((name) => [name, {}])),
      };
      return { body: { ...fieldsIn(body), editmeta }, status };
    },
  });
  const issue = made.jira.issues.get("PROJ-1");
  assert.ok(issue);
  Object.assign(issue.fields, { project }, fields);
  const read = async (
    input: Partial<Omit<typeof readItem.input.Type, "id">> & {
      readonly id?: string;
    } = {}
  ) => ok(await made.run(call(readItem, { id: ID, ...input })));
  return { ...made, issue, read };
};

/** The rest of the paths a function asked Jira, with the method. */
export const askedFor = (
  sent: readonly { readonly method: string; readonly path: string }[]
) =>
  sent.flatMap(({ method, path }) =>
    path.startsWith("/ex/")
      ? [`${method} ${path.split("/rest/api/3")[1] ?? ""}`]
      : []
  );
