// The functions written by hand that a customer or a desk's people hear of. Each asks the person
// first: its line and what it takes are in marks/by-hand.ts, its handler beside the reads.
import { askedByHand, namesField, openInput } from "atlassian";
import { Schema } from "effect";

import { EMAIL } from "../lacks.ts";
import {
  addAttachmentsMark,
  addCustomersMark,
  answerApprovalMark,
  createCommentMark,
  createCustomerMark,
  createRequestMark,
  transitionRequestMark,
} from "../marks/by-hand.ts";
import { SOME_ADDED } from "../marks/requests.ts";
import { Approval, Comment, CustomerRequest } from "./requests.ts";
import {
  account,
  Failure,
  NumericId,
  RequestKey,
  site,
  text,
} from "./shared.ts";

/** Said by every call that writes on a request: nothing decides it for the caller. */
const readByCustomer = (what: string) =>
  Schema.Boolean.annotate({
    description: `Whether the customer reads ${what}: true for a public reply, false for an internal note.`,
  });

export const createRequestAsked = askedByHand(
  {
    title: "Raise a request",
    description:
      "Raises a customer request in a service desk, in the person's name or on behalf of a customer. jira-service-management::request-types::list and jira-service-management::request-types::fields say which types there are and what each needs.",
    error: Failure,
    id: "jira-service-management::requests::create",
    input: openInput({
      account,
      description: Schema.optionalKey(text("Plain text.")),
      fields: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.Json).annotate({
          description:
            'More fields by id, as the request type\'s fields list them: {"priority": {"id": "2"}}. Not summary or description, which have inputs of their own.',
        })
      ),
      names: namesField(createRequestMark),
      on_behalf_of: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1)).annotate({
          description: "The customer to raise it for, by account id.",
        })
      ),
      request_type_id: NumericId,
      service_desk_id: NumericId,
      site,
      summary: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(255)
      ),
    }),
    output: CustomerRequest,
  },
  createRequestMark
);
export const createRequest = createRequestAsked.contract;
export const describeCreateRequest = createRequestAsked.line;

export const createCommentAsked = askedByHand(
  {
    title: "Comment on a request",
    description:
      "Adds a comment to a customer request: a public reply the customer reads, or with public false an internal note for agents only.",
    error: Failure,
    id: "jira-service-management::comments::create",
    input: openInput({
      account,
      key: RequestKey,
      names: namesField(createCommentMark),
      public: readByCustomer("it"),
      site,
      text: text("Plain text."),
    }),
    output: Comment,
  },
  createCommentMark
);
export const createComment = createCommentAsked.contract;
export const describeCreateComment = createCommentAsked.line;

export const transitionRequestAsked = askedByHand(
  {
    title: "Move a request to its next step",
    description:
      "Moves a customer request by one of the transitions jira-service-management::transitions::list gives, optionally with a comment the customer may read.",
    error: Failure,
    id: "jira-service-management::requests::transition",
    input: openInput({
      account,
      comment: Schema.optionalKey(
        text("A comment to add with the move. The customer may read it.")
      ),
      key: RequestKey,
      names: namesField(transitionRequestMark),
      site,
      transition_id: NumericId,
    }),
    output: Schema.Struct({
      before: Schema.Struct({
        status: Schema.NullOr(Schema.String).annotate({
          description: "The status it had; null when Atlassian did not say.",
        }),
      }),
      key: Schema.String,
    }),
  },
  transitionRequestMark
);
export const transitionRequest = transitionRequestAsked.contract;
export const describeTransitionRequest = transitionRequestAsked.line;

export const answerApprovalAsked = askedByHand(
  {
    title: "Answer an approval",
    description:
      "Approves or declines an approval of a customer request, in the person's name.",
    error: Failure,
    id: "jira-service-management::approvals::answer",
    input: openInput({
      account,
      approval_id: NumericId,
      decision: Schema.Literals(["approve", "decline"]),
      key: RequestKey,
      names: namesField(answerApprovalMark),
      site,
    }),
    output: Approval,
  },
  answerApprovalMark
);
export const answerApproval = answerApprovalAsked.contract;
export const describeAnswerApproval = answerApprovalAsked.line;

const File = Schema.Struct({
  base64: Schema.String.annotate({ description: "The file's bytes." }),
  content_type: Schema.String.annotate({ description: "Such as image/png." }),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
});

export const addAttachmentsAsked = askedByHand(
  {
    title: "Attach a file to a request",
    description:
      "Attaches files to a customer request, optionally with a comment: public, as the customer sees it in the portal, or with public false for agents only.",
    error: Failure,
    id: "jira-service-management::attachments::add",
    input: openInput({
      account,
      comment: Schema.optionalKey(text("Plain text added with the files.")),
      files: Schema.Array(File).check(Schema.isMinLength(1)),
      key: RequestKey,
      names: namesField(addAttachmentsMark),
      public: readByCustomer("them"),
      site,
    }),
    output: Schema.Struct({
      attachments: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  },
  addAttachmentsMark
);
export const addAttachments = addAttachmentsAsked.contract;
export const describeAddAttachments = addAttachmentsAsked.line;

export const createCustomerAsked = askedByHand(
  {
    title: "Create a customer",
    description:
      "Makes a customer account on the site for an email address, for no desk in particular; the account signed in has to be a Jira administrator. They may be mailed: Atlassian's reference does not say. jira-service-management::api::invite-customer invites somebody to one desk by email instead, and mails them.",
    error: Failure,
    id: "jira-service-management::customers::create",
    input: openInput({
      account,
      display_name: Schema.String.check(Schema.isMinLength(1)),
      email: Schema.String.check(Schema.isPattern(EMAIL)),
      site,
    }),
    output: Schema.Struct({ account_id: Schema.String }),
  },
  createCustomerMark
);
export const createCustomer = createCustomerAsked.contract;
export const describeCreateCustomer = createCustomerAsked.line;

export const addCustomersAsked = askedByHand(
  {
    title: "Add customers to a service desk",
    description: `Lets people who have an account on the site into a service desk as its customers, by account id, so they can raise requests in it; the account signed in has to administer the desk. They may be mailed: Atlassian's reference does not say. Whoever is a customer of it already stays one. ${SOME_ADDED}`,
    error: Failure,
    id: "jira-service-management::customers::add",
    input: openInput({
      account,
      account_ids: Schema.Array(
        Schema.String.check(Schema.isPattern(/\S/u))
      ).check(Schema.isMinLength(1)),
      names: namesField(addCustomersMark),
      service_desk_id: NumericId,
      site,
    }),
    output: Schema.Struct({ done: Schema.Boolean }),
  },
  addCustomersMark
);
export const addCustomers = addCustomersAsked.contract;
export const describeAddCustomers = addCustomersAsked.line;
