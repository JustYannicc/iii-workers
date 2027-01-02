// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected npm account; without it the default account is used.
import { AccountLabel } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  account,
  deprecateAsk,
  Failure,
  PackageName,
  publishAsk,
  stageAsk,
  setTagAsk,
  removeTagAsk,
} from "./asks.ts";

export {
  AccountNotFound,
  ServiceRefused,
  SignInRequired,
} from "connect/service-contract";
export { NeedsPersonApproval } from "person-approval/contract";
export { named, PackageName, Tag, Version } from "./asks.ts";

/** The package file is not what the call says it is, or cannot be published. Nothing was sent. */
export class PackageRefused extends Schema.TaggedError<PackageRefused>()(
  "PackageRefused",
  { reason: Schema.String }
) {
  override get message() {
    return `Nothing was sent to npm: ${this.reason}`;
  }
}

export const accountStatus = defineFunction({
  title: "Check your npm account",
  description:
    "Read the saved state of a named or default npm account in Connect. This makes no registry request and says nothing about publishing rights.",
  error: Failure,
  id: "npm::account::status",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    account: AccountLabel,
    checked_at: Schema.optionalKey(Schema.String),
    has_check_error: Schema.Boolean,
    status: Schema.Literals(["connected", "needs_sign_in", "unchecked"]),
  }),
  readOnly: true,
});

export const listPackages = defineFunction({
  title: "List your packages",
  description:
    "Lists the packages one npm account can reach, and whether it may publish each or only read it. ServiceRefused with status 403 means the key may lack permission to list packages.",
  error: Failure,
  id: "npm::packages::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    packages: Schema.Array(
      Schema.Struct({
        access: Schema.Literals(["write", "read"]),
        name: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const getPackage = defineFunction({
  title: "Show a package",
  description:
    "Reads one package on npm: its tags and its newest versions, with when each was published and whether it is deprecated. Look here before publishing, and after a publish whose answer was lost.",
  error: Failure,
  id: "npm::packages::get",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })).annotate(
        {
          description:
            "Most versions to return, newest first; 20 unless given.",
        }
      )
    ),
    package: PackageName,
  }),
  output: Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    name: Schema.String,
    tags: Schema.Record(Schema.String, Schema.String).annotate({
      description: "Each tag and the version it points at.",
    }),
    version_count: Schema.Int,
    versions: Schema.Array(
      Schema.Struct({
        deprecated: Schema.optionalKey(Schema.String),
        published_at: Schema.optionalKey(Schema.String),
        version: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

const ReleaseFailure = Schema.Union([
  Failure,
  PackageRefused,
  NeedsPersonApproval,
]);

const PUBLISH = "npm::packages::publish";
export const publishPackage = defineFunction({
  title: "Publish a package",
  approvalDescribe: describeId({ id: PUBLISH }),
  description:
    "Publishes one version of a package to npm from a .tgz in storage. Everyone who can install the package gets it, and a version number can never be used twice, so it runs only after the person approves exactly this call. ServiceRefused with status 401 means the token was made without Bypass two-factor authentication; 403 that the version exists already or the token may not write this package; code E_STAGE_REQUIRED that the token may only stage: use npm::packages::stage.",
  error: ReleaseFailure,
  id: PUBLISH,
  input: publishAsk.input,
  onBehalf: "sends",
  output: Schema.Struct({
    name: Schema.String,
    tag: Schema.String,
    url: Schema.String,
    version: Schema.String,
  }),
});
export const describePublish = describeContract({
  ...publishPackage,
  input: publishAsk.described,
});

const STAGE = "npm::packages::stage";
export const stagePackage = defineFunction({
  title: "Hand in a package for release",
  approvalDescribe: describeId({ id: STAGE }),
  description:
    "Hands one version of a package to npm without releasing it: a maintainer releases it on npmjs.com with their two-factor code. For a token that may not publish directly. A name new to npm becomes publicly visible at once, with an empty placeholder version. It runs only after the person approves exactly this call.",
  error: ReleaseFailure,
  id: STAGE,
  input: stageAsk.input,
  onBehalf: "sends",
  output: Schema.Struct({
    name: Schema.String,
    stage_id: Schema.String,
    version: Schema.String,
  }),
});
export const describeStage = describeContract({
  ...stagePackage,
  input: stageAsk.described,
});

const SET_TAG = "npm::tags::set";
export const setTag = defineFunction({
  title: "Point a tag at a version",
  approvalDescribe: describeId({ id: SET_TAG }),
  description:
    "Points a package's tag at one of its published versions; moving latest changes what everyone installs. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: SET_TAG,
  input: setTagAsk.input,
  onBehalf: "sends",
  output: Schema.Struct({ tag: Schema.String, version: Schema.String }),
});
export const describeSetTag = describeContract({
  ...setTag,
  input: setTagAsk.described,
});

const REMOVE_TAG = "npm::tags::remove";
export const removeTag = defineFunction({
  title: "Remove a tag",
  approvalDescribe: describeId({ id: REMOVE_TAG }),
  description:
    "Removes a tag from a package; its versions stay. npm keeps latest, which can only be moved. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: REMOVE_TAG,
  input: removeTagAsk.input,
  onBehalf: "sends",
  output: Schema.Struct({ removed: Schema.Literal(true) }),
});
export const describeRemoveTag = describeContract({
  ...removeTag,
  input: removeTagAsk.described,
});

const DEPRECATE = "npm::packages::deprecate";
export const deprecatePackage = defineFunction({
  title: "Mark a version as deprecated",
  approvalDescribe: describeId({ id: DEPRECATE }),
  description:
    "Marks one version of a package as deprecated, or lifts that: everyone who installs it sees the message, and it can still be installed. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, PackageRefused, NeedsPersonApproval]),
  id: DEPRECATE,
  input: deprecateAsk.input,
  onBehalf: "sends",
  output: Schema.Struct({ deprecated: Schema.Boolean }),
});
export const describeDeprecate = describeContract({
  ...deprecatePackage,
  input: deprecateAsk.described,
});
