// Requests, their customers and organisations: nearly everything here is mailed to a customer, or
// decides what one may see. Reporter, participants and approvers are mailed of public changes:
// https://support.atlassian.com/jira-service-management-cloud/docs/what-notifications-do-my-customers-and-service-desk-team-receive/
import {
  addressSaid,
  either,
  exact,
  quoted,
  richText,
  someone,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { quotedText } from "person-approval/line";

import { idOf, kept } from "../before.ts";
import { EMAIL, lacks } from "../lacks.ts";
import {
  approvalName,
  askedFor,
  deskName,
  issueTypeName,
  organizationName,
  ratingNow,
  reporter,
  requestSummary,
  requestTypeName,
  transitionName,
} from "../names/desk.ts";
import { asks } from "../names/reads.ts";
import { requestFields, wrongFields } from "../shows/fields.ts";
import { calledWithId, withId } from "../shows/named.ts";
import { DESK } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

/** A request as a line names it: its key and its summary. */
export const theRequest = (
  { most, name }: Pick<LineOf<"request">, "most" | "name">,
  key: string
) => `${wholeId(key)} ${quoted(name("request"), most)}`;

const request = ({ most, name, text }: LineOf<"request">) =>
  theRequest({ most, name }, text("issueIdOrKey"));

const CLOSED_NAMES =
  "Atlassian took user names out of use; name people by accountIds";
const SAID_ABOVE = "the call says it already, outside its body";

const people = ({ given, holder }: Pick<LineOf<string>, "given" | "holder">) =>
  textsAt(given, "body", "accountIds").map(holder).join(", ");

const taking: Show = (value, { holder }) =>
  Array.isArray(value) && value.length > 0
    ? `with ${textsAt({ value }, "value").map(holder).join(", ")} taking part`
    : undefined;

/** A request type by its name; a desk can have two of one name. */
export const theType = (
  call: Pick<LineOf<"type">, "most" | "name" | "text">,
  field: string
) => withId(call, "type", field);

/** Why a call without everybody it is about is refused. */
const somebody = (given: Given) =>
  lacks("body.accountIds", "has to name whom")(given) ??
  (textsAt(given, "body", "accountIds").every((id) => id.trim() !== "")
    ? undefined
    : "body.accountIds holds an empty id");

/** Why an address that is none is refused. */
const anAddress = (given: Given) =>
  EMAIL.test(textAt(given, "body", "email") ?? "")
    ? undefined
    : "body.email has to be the address, as in: ada@example.com";

/** Who reads a comment, ahead of everything else the line says. */
export const readBy = (toCustomer: boolean) =>
  toCustomer
    ? "PUBLIC, THE CUSTOMER READS THIS. "
    : "Internal note, the customer does not read it. ";

/** A request's status now, to know where it came from. */
export const statusNow = (field: string) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { request: idOf(given, field) },
        path: `${DESK}/request/{request}`,
      }),
    ["currentStatus"]
  );

/** Atlassian's reference does not say whether either is mailed. */
const MAYBE_MAILED = "They may be mailed";
/** What an account made for an address lets its owner do, by the desks' own settings. */
export const newCustomer = (email: string, called: string, most: number) =>
  `Make ${addressSaid(email, most)} a customer of the WHOLE SITE, called ${whole(called)}. They get an account, and can use every desk that is open to anyone with one. ${MAYBE_MAILED}`;
/** People let into a desk, by their names and the ends of their ids. */
export const intoDesk = (who: string, desk: string) =>
  `Make ${who} a customer of the desk ${whole(desk)}. They can see it and raise requests there. ${MAYBE_MAILED}`;
export const NEW_CUSTOMER_WHY =
  "Somebody gets an account on the site, and may be mailed about it.";
export const INTO_DESK_WHY =
  "They see a desk they may not have seen before, and may be mailed about it.";
/** By Atlassian's own words for its 400. */
export const SOME_ADDED =
  "When one of the ids is nobody's, it fails with status 400, and Atlassian may have added the others all the same: look at the desk's customers before calling again.";
const ONLY_THE_CODE =
  "it only changes the code Atlassian answers when they are there already";

const MAILED = "They are mailed, and see the request from then on";

export const requests: DeskMarks = {
  "api::add-customers": {
    asks: asks({
      names: { desk: deskName() },
      people: ["body.accountIds"],
      said: ["body.accountIds", "serviceDeskId"],
      says: (call) => intoDesk(people(call), call.name("desk")),
    }),
    mark: "sends",
    note: SOME_ADDED,
    refusedFor: somebody,
    why: INTO_DESK_WHY,
    without: { "body.usernames": CLOSED_NAMES },
  },
  "api::create-customer": {
    asks: asks({
      said: ["body.displayName", "body.email"],
      says: ({ most, text }) =>
        newCustomer(text("body.email"), text("body.displayName"), most),
    }),
    mark: "sends",
    refusedFor: (given) =>
      anAddress(given) ??
      lacks("body.displayName", "has to be their name")(given),
    why: NEW_CUSTOMER_WHY,
    without: {
      "body.fullName":
        "Atlassian took it out of use; body.displayName is the name",
      strictConflictStatusCode: ONLY_THE_CODE,
    },
  },
  "api::add-request-participants": {
    asks: asks({
      names: { request: requestSummary() },
      people: ["body.accountIds"],
      said: ["body.accountIds", "issueIdOrKey"],
      says: (call) => `Add ${people(call)} to ${request(call)}. ${MAILED}`,
    }),
    mark: "sends",
    refusedFor: somebody,
    why: "They are mailed, and see the request from then on.",
    without: { "body.usernames": CLOSED_NAMES },
  },
  "api::answer-approval": {
    asks: asks({
      names: {
        approval: approvalName("issueIdOrKey", "approvalId"),
        reporter: reporter(),
        request: requestSummary(),
      },
      said: ["approvalId", "body.decision", "issueIdOrKey"],
      says: (call) =>
        `${call.text("body.decision").toUpperCase()} ${whole(call.name("approval"))} (${wholeId(call.text("approvalId"))}) of ${request(call)}, raised by ${whole(call.name("reporter"))}, in the person's name`,
    }),
    mark: "sends",
    refusedFor: lacks("body.decision", "has to say approve or decline"),
    why: "The person who asked is told, and a change or a purchase can follow.",
  },
  "api::create-customer-request": {
    asks: asks({
      also: {
        "body.isAdfRequest": either(
          "its texts formatted",
          "its texts as they stand"
        ),
        "body.raiseOnBehalfOf": someone("in the name of"),
        "body.requestFieldValues": requestFields,
        "body.requestParticipants": taking,
      },
      names: {
        ...askedFor(
          "body.serviceDeskId",
          "body.requestTypeId",
          "body.requestFieldValues"
        ),
        desk: deskName("body.serviceDeskId"),
        type: requestTypeName("body.serviceDeskId", "body.requestTypeId"),
      },
      people: ["body.raiseOnBehalfOf", "body.requestParticipants"],
      said: ["body.requestTypeId", "body.serviceDeskId"],
      says: (call) =>
        `Raise a request at the desk ${whole(call.name("desk"))}, ${theType(call, "body.requestTypeId")}. Those in it are mailed`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.serviceDeskId", "has to name the desk")(given) ??
      lacks("body.requestTypeId", "has to name the request type")(given) ??
      wrongFields("body.requestFieldValues")(given),
    why: "The desk's people work on it, and those it names are mailed.",
    without: {
      "body.channel": "Atlassian sets where a request came from",
      "body.form": "a line cannot show the answers of a form",
    },
  },
  "api::create-request-comment": {
    asks: asks({
      also: { "body.body": richText("saying") },
      names: { request: requestSummary() },
      said: ["body.public", "issueIdOrKey"],
      says: (call) =>
        `${readBy(valueAt(call.given, "body", "public") === true)}Comment on ${request(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.body", "has to be the text")(given) ??
      lacks(
        "body.public",
        "has to say whether the customer reads it: true or false"
      )(given),
    why: "The customer, or the desk's people, read it and are mailed.",
  },
  "api::delete-feedback": {
    asks: asks({
      names: { rating: ratingNow, request: requestSummary("requestIdOrKey") },
      said: ["requestIdOrKey"],
      says: (call) =>
        `Delete for good the rating ${quoted(call.name("rating"), call.most, quotedText)} of ${theRequest(call, call.text("requestIdOrKey"))}`,
    }),
    mark: "sends",
    why: "Takes from the desk's people what a customer told them.",
  },
  "api::invite-customer": {
    asks: asks({
      also: { "body.displayName": exact("called") },
      names: { desk: deskName() },
      said: ["body.email", "serviceDeskId"],
      says: ({ most, name, text }) =>
        `Invite ${addressSaid(text("body.email"), most)} as a customer of the desk ${whole(name("desk"))}. They get a mail and an account`,
    }),
    mark: "sends",
    refusedFor: anAddress,
    why: "Atlassian mails them an invitation.",
    without: {
      strictConflictStatusCode: ONLY_THE_CODE,
    },
  },
  "api::perform-customer-transition": {
    asks: asks({
      also: { "body.additionalComment.body": richText("saying") },
      names: {
        request: requestSummary(),
        transition: transitionName("issueIdOrKey", "body.id"),
      },
      said: ["body.id", "issueIdOrKey"],
      says: (call) =>
        `${valueAt(call.given, "body", "additionalComment") === undefined ? "" : "THE CUSTOMER MAY READ THE COMMENT. "}Move ${request(call)} by ${whole(call.name("transition"))} (${wholeId(call.text("body.id"))}). The customer may be mailed`,
    }),
    before: statusNow("issueIdOrKey"),
    mark: "sends",
    refusedFor: lacks("body.id", "has to name the transition"),
    why: "The customer may be mailed, and automation can start from it.",
  },
  "api::post-feedback": {
    asks: asks({
      also: {
        "body.comment.body": words("saying"),
        "body.type": exact("of the kind"),
      },
      names: { request: requestSummary("requestIdOrKey") },
      said: ["body.rating", "requestIdOrKey"],
      says: (call) =>
        `Rate ${theRequest(call, call.text("requestIdOrKey"))} ${call.text("body.rating")} of 5, for the desk's people to see`,
    }),
    mark: "sends",
    refusedFor: lacks("body.rating", "has to say how many of 5"),
    why: "The desk's people read it.",
  },
  "api::remove-request-participants": {
    asks: asks({
      names: { request: requestSummary() },
      people: ["body.accountIds"],
      said: ["body.accountIds", "issueIdOrKey"],
      says: (call) =>
        `Take ${people(call)} off ${request(call)}. They no longer hear of it, and may no longer see it`,
    }),
    mark: "sends",
    refusedFor: somebody,
    why: "Takes a request from somebody who followed it.",
    without: { "body.usernames": CLOSED_NAMES },
  },
};

const organization = { organization: organizationName("organizationId") };
const access = {
  desk: deskName(),
  organization: organizationName("body.organizationId"),
};
const theOrganization = (
  call: Pick<LineOf<"organization">, "most" | "name" | "text">,
  field = "organizationId"
) => `the organisation ${withId(call, "organization", field)}`;

export const customers: DeskMarks = {
  "api::add-organization": {
    asks: asks({
      names: access,
      said: ["body.organizationId", "serviceDeskId"],
      says: (call) =>
        `Let everyone in ${theOrganization(call, "body.organizationId")} use the desk ${whole(call.name("desk"))}, and share requests there`,
    }),
    mark: "sends",
    why: "Lets people in who could not see the desk.",
    without: { "body.serviceDeskId": SAID_ABOVE },
  },
  "api::add-users-to-organization": {
    asks: asks({
      names: organization,
      people: ["body.accountIds"],
      said: ["body.accountIds", "organizationId"],
      says: (call) =>
        `Put ${people(call)} into ${theOrganization(call)}. They can see the requests shared with it`,
    }),
    mark: "sends",
    refusedFor: somebody,
    why: "Shows them what they could not see before.",
    without: {
      "body.organizationId": SAID_ABOVE,
      "body.usernames": CLOSED_NAMES,
    },
  },
  "api::create-organization": {
    asks: asks({
      said: ["body.name"],
      says: ({ text }) =>
        `Make the organisation ${whole(text("body.name"))}, with nobody in it, for every desk's admins to use`,
    }),
    mark: "sends",
    refusedFor: lacks("body.name", "has to be its name"),
    why: "The admins of every desk see it.",
  },
  "api::create-request-type": {
    asks: asks({
      also: {
        "body.description": words("about"),
        "body.helpText": words("helping with"),
        "body.issueTypeId": calledWithId("making the issue type", "issueType"),
      },
      names: { desk: deskName(), issueType: issueTypeName("body.issueTypeId") },
      said: ["body.name", "serviceDeskId"],
      says: ({ name, text }) =>
        `Add the request type ${whole(text("body.name"))} to the desk ${whole(name("desk"))}. Customers see it once somebody puts it in a group`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.name", "has to be its name")(given) ??
      lacks("body.issueTypeId", "has to name the issue type")(given),
    why: "The desk's people see it, and customers once it is in a group.",
  },
  "api::delete-request-type": {
    asks: asks({
      names: {
        desk: deskName(),
        type: requestTypeName("serviceDeskId", "requestTypeId"),
      },
      said: ["requestTypeId", "serviceDeskId"],
      says: (call) =>
        `Delete for good the request type ${theType(call, "requestTypeId")} of the desk ${whole(call.name("desk"))}. EVERY request that has it loses it, and its customer is no longer mailed about it`,
    }),
    mark: "sends",
    why: "Takes it from every request, for good.",
  },
  "api::remove-customers": {
    asks: asks({
      names: { desk: deskName() },
      people: ["body.accountIds"],
      said: ["body.accountIds", "serviceDeskId"],
      says: (call) =>
        `Take ${people(call)} off the desk ${whole(call.name("desk"))}. They can no longer raise requests there`,
    }),
    mark: "sends",
    refusedFor: somebody,
    why: "Takes a desk from people who used it.",
    without: { "body.usernames": CLOSED_NAMES },
  },
  "api::remove-organization": {
    asks: asks({
      names: access,
      said: ["body.organizationId", "serviceDeskId"],
      says: (call) =>
        `Take ${theOrganization(call, "body.organizationId")} off the desk ${whole(call.name("desk"))}: nobody in it can use the desk through it any more`,
    }),
    mark: "sends",
    why: "Takes a desk from everyone in it.",
    without: { "body.serviceDeskId": SAID_ABOVE },
  },
  "api::remove-users-from-organization": {
    asks: asks({
      names: organization,
      people: ["body.accountIds"],
      said: ["body.accountIds", "organizationId"],
      says: (call) =>
        `Take ${people(call)} out of ${theOrganization(call)}. They no longer see the requests shared with it`,
    }),
    mark: "sends",
    refusedFor: somebody,
    why: "Takes from them what the organisation shares.",
    without: {
      "body.organizationId": SAID_ABOVE,
      "body.usernames": CLOSED_NAMES,
    },
  },
};
