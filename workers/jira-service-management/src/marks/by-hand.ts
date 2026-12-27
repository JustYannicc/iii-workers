// The functions written by hand that ask, each as the generated one beside it does: the same
// events mail the same people. Whoever reads a comment or a file is said first.
import {
  quoted,
  richText,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { Asks, Given, LineOf } from "atlassian";
import { Predicate } from "effect";

import {
  approvalName,
  askedFor,
  deskName,
  reporter,
  requestSummary,
  requestTypeName,
  transitionName,
} from "../names/desk.ts";
import { asks } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { requestFields, wrongFields } from "../shows/fields.ts";
import { files } from "../shows/files.ts";
import {
  INTO_DESK_WHY,
  intoDesk,
  NEW_CUSTOMER_WHY,
  newCustomer,
  readBy,
  theRequest,
  theType,
} from "./requests.ts";

type DeskAsks = Asks<Site, Fails, Needs>;

const request = { request: requestSummary("key") };
const named = (call: Pick<LineOf<"request">, "most" | "name" | "text">) =>
  theRequest(call, call.text("key"));
const isPublic = ({ given }: Pick<LineOf<string>, "given">) =>
  valueAt(given, "public") === true;

/** The fields that have an input of their own here: standing in both, one would go out unseen. */
const OWN = new Set(["description", "summary"]);
const twice = (given: Given) => {
  const fields = valueAt(given, "fields");
  const name = Object.keys(Predicate.isObject(fields) ? fields : {}).find(
    (each) => OWN.has(each.toLowerCase())
  );
  return name === undefined
    ? undefined
    : `fields.${name} is not taken: ${name.toLowerCase()} is the input for it`;
};

export const createRequestMark: DeskAsks = {
  asks: asks({
    also: { description: words("saying"), fields: requestFields },
    names: {
      ...askedFor("service_desk_id", "request_type_id", "fields"),
      desk: deskName("service_desk_id"),
      type: requestTypeName("service_desk_id", "request_type_id"),
    },
    people: ["on_behalf_of"],
    said: ["on_behalf_of", "request_type_id", "service_desk_id", "summary"],
    says: (call) => {
      const { given, holder, most, name, text } = call;
      const whose = textAt(given, "on_behalf_of");
      return `Raise ${quoted(text("summary"), most)} at the desk ${whole(name("desk"))}, ${theType(call, "request_type_id")}${whose === undefined ? "" : `, IN THE NAME OF ${holder(whose)}, who is mailed about it`}`;
    },
  }),
  mark: "sends",
  refusedFor: (given) => twice(given) ?? wrongFields("fields")(given),
  why: "The desk's people work on it, and whoever it is raised for is mailed.",
};

export const transitionRequestMark: DeskAsks = {
  asks: asks({
    also: { comment: richText("saying") },
    names: {
      ...request,
      transition: transitionName("key", "transition_id"),
    },
    said: ["key", "transition_id"],
    says: (call) =>
      `${valueAt(call.given, "comment") === undefined ? "" : "THE CUSTOMER MAY READ THE COMMENT. "}Move ${named(call)} by ${whole(call.name("transition"))} (${wholeId(call.text("transition_id"))}). The customer may be mailed`,
  }),
  mark: "sends",
  why: "The customer may be mailed, and automation can start from it.",
};

export const createCustomerMark: DeskAsks = {
  asks: asks({
    said: ["display_name", "email"],
    says: ({ most, text }) =>
      newCustomer(text("email"), text("display_name"), most),
  }),
  mark: "sends",
  why: NEW_CUSTOMER_WHY,
};

export const addCustomersMark: DeskAsks = {
  asks: asks({
    names: { desk: deskName("service_desk_id") },
    people: ["account_ids"],
    said: ["account_ids", "service_desk_id"],
    says: ({ given, holder, name }) =>
      intoDesk(
        textsAt(given, "account_ids").map(holder).join(", "),
        name("desk")
      ),
  }),
  mark: "sends",
  why: INTO_DESK_WHY,
};

export const createCommentMark: DeskAsks = {
  asks: asks({
    also: { text: richText("saying") },
    names: request,
    said: ["key", "public"],
    says: (call) => `${readBy(isPublic(call))}Comment on ${named(call)}`,
  }),
  mark: "sends",
  why: "The customer, or the desk's people, read it and are mailed.",
};

export const addAttachmentsMark: DeskAsks = {
  asks: asks({
    also: { comment: richText("saying"), files },
    names: request,
    said: ["key", "public"],
    says: (call) =>
      `${readBy(isPublic(call))}Attach to ${named(call)}, unseen here`,
  }),
  mark: "sends",
  why: "The customer, or the desk's people, can open the files and are mailed.",
};

export const answerApprovalMark: DeskAsks = {
  asks: asks({
    names: {
      ...request,
      approval: approvalName("key", "approval_id"),
      reporter: reporter("key"),
    },
    said: ["approval_id", "decision", "key"],
    says: (call) =>
      `${call.text("decision").toUpperCase()} ${whole(call.name("approval"))} (${wholeId(call.text("approval_id"))}) of ${named(call)}, raised by ${whole(call.name("reporter"))}, in the person's name`,
  }),
  mark: "sends",
  why: "The person who asked is told, and a change or a purchase can follow.",
};
