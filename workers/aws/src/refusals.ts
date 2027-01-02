/* oxlint-disable max-classes-per-file -- the two refusals, beside the functions that raise them. */
// What a person does in the AWS access portal that no function here does for an agent. Each has
// a function anyway, so an agent that reaches for it learns why and what to do instead, rather
// than finding nothing. NotPossible: it would hand an agent a credential or change the person's
// own sign-in. NotOffered: it needs a route, named in the failure.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { Failure, reads, RoleName, signIn as account } from "./shapes.ts";

export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, instead: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason} Instead: ${this.instead}`;
  }
}

export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not offered: ${this.reason} What it needs: ${this.route}`;
  }
}

export const target = {
  account,
  aws_account: Schema.String.annotate({
    description: "The AWS account, by its twelve-digit id or its name.",
  }),
  role: RoleName,
};

/** A refusing function changes nothing; it says why, for the sign-in it names. */
export const refuses = reads;

/** A contract with the failure its handler always answers with. */
export const refusing = <C extends object, R extends NotPossible | NotOffered>(
  contract: C,
  refusal: R
) => Object.assign(contract, { refusal });

export const consoleOpen = refusing(
  defineFunction({
    title: "Open the AWS Console (not offered)",
    ...refuses,
    description:
      "Opens the AWS Management Console as an account and role, as the access portal's account link does. Always fails with NotPossible: the link is a console session.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::console::open",
    input: Schema.Struct(target),
    output: Schema.Struct({ url: Schema.String }),
  }),
  new NotPossible({
    capability: "Opening the AWS console",
    instead: "the person opens the console from the access portal.",
    reason:
      "a console sign-in link is a session as that role, usable by whoever holds it, and no credential leaves connect.",
  })
);

export const credentialsGet = refusing(
  defineFunction({
    title: "Get access keys (not offered)",
    ...refuses,
    description:
      "Gives the access keys of an account and role, as the access portal's 'Access keys' button does. Always fails with NotPossible: they are credentials.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::credentials::get",
    input: Schema.Struct(target),
    output: Schema.Struct({ access_key_id: Schema.String }),
  }),
  new NotPossible({
    capability: "Handing out access keys",
    instead:
      "the person takes the keys from the access portal themselves; the worker's own functions go through connect, which signs each request as the role and hands no function its keys.",
    reason:
      "a role's keys are a credential, and no credential reaches a function or an agent.",
  })
);

export const mfaRegister = refusing(
  defineFunction({
    title: "Register a second factor (not offered)",
    ...refuses,
    description:
      "Registers or removes an MFA device for the person's access portal sign-in. Always fails with NotPossible: it changes how the person signs in.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::mfa::register",
    input: Schema.Struct({ account }),
    output: Schema.Struct({ done: Schema.Boolean }),
  }),
  new NotPossible({
    capability: "Managing MFA devices",
    instead:
      "the person does it in the access portal (MFA devices) or through the company's identity provider.",
    reason:
      "it changes the person's own sign-in, which only the person may do.",
  })
);

export const applicationsList = refusing(
  defineFunction({
    title: "List other applications (not offered)",
    ...refuses,
    description:
      "Lists the applications the access portal shows besides AWS accounts (its Applications tab). Fails with NotOffered, naming what it needs.",
    error: Schema.Union([Failure, NotOffered]),
    id: "aws::applications::list",
    input: Schema.Struct({ account }),
    output: Schema.Struct({
      applications: Schema.Array(
        Schema.Struct({ name: Schema.String, url: Schema.String })
      ),
    }),
  }),
  new NotOffered({
    capability: "Listing the portal's applications",
    route:
      "the web-sessions worker: the access portal described as a site, a person signing the portal in once on Connect's page, and the Applications tab read as that account.",
    reason:
      "AWS's documented portal API lists accounts and roles only; the applications have no documented call.",
  })
);

/** Where an object may move between S3 and iii's storage without a link passing through a worker. */
const OBJECT_ROUTE =
  "connect fetching the object into iii's storage itself (or putting it from there), signed as the role, or a bucket of iii's storage backed by S3 whose requests connect signs as the role (a provider-worker bucket this worker serves); either way neither the presigned link nor the role's keys pass through a function.";

const OBJECT_REASON =
  "a presigned link is a credential as the role, usable by whoever holds it; handing it to another worker (iii's web worker, to fetch) puts it in that worker's input and traces.";

const objectInput = Schema.Struct({
  ...target,
  bucket: Schema.String.annotate({ description: "The S3 bucket." }),
  key: Schema.String.annotate({ description: "The object's key." }),
  storage_key: Schema.String.annotate({
    description: "The key in iii's storage.",
  }),
});

export const download = refusing(
  defineFunction({
    title: "Download from S3 (not offered)",
    ...refuses,
    description:
      "Brings one object from S3 into iii's storage, as an AWS account and role. Fails with NotOffered, naming what it needs: the presigned link must not pass through a worker.",
    error: Schema.Union([Failure, NotOffered]),
    id: "aws::objects::download",
    input: objectInput,
    output: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  }),
  new NotOffered({
    capability: "Bringing an object from S3 into iii's storage",
    reason: OBJECT_REASON,
    route: OBJECT_ROUTE,
  })
);

export const upload = refusing(
  defineFunction({
    title: "Upload to S3 (not offered)",
    ...refuses,
    description:
      "Puts an object from iii's storage into S3, as an AWS account and role. Fails with NotOffered, naming what it needs: the presigned link must not pass through a worker.",
    error: Schema.Union([Failure, NotOffered]),
    id: "aws::objects::upload",
    input: objectInput,
    output: Schema.Struct({ bytes: Schema.Int }),
  }),
  new NotOffered({
    capability: "Putting an object from iii's storage into S3",
    reason: OBJECT_REASON,
    route: OBJECT_ROUTE,
  })
);
