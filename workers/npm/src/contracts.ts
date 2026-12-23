// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected npm account; without it the default account is used.
import { AccountLabel, serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

export {
  AccountNotFound,
  ServiceRefused,
  SignInRequired,
} from "connect/service-contract";
export { NeedsPersonApproval } from "person-approval/contract";

export const named = { id: "npm", name: "npm" } as const;
const { account, Failure } = serviceContract(named);

/** The package file is not what the call says it is, or cannot be published. Nothing was sent. */
export class PackageRefused extends Schema.TaggedError<PackageRefused>()(
  "PackageRefused",
  { reason: Schema.String }
) {
  override get message() {
    return `Nothing was sent to npm: ${this.reason}`;
  }
}

/** A package's name; npm allows 214 characters, the scope included. */
export const PackageName = Schema.String.check(
  Schema.isMaxLength(214),
  Schema.isPattern(/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u)
).annotate({
  description: "The package's name, with its scope, such as @scope/name.",
});

/** One exact version: digits, then a pre-release or build part, never a range. */
export const Version = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u
  )
).annotate({ description: "One exact version, such as 1.4.0." });

/** npm refuses a tag that reads as a version, so one starts with a letter and is not `v1`. */
export const Tag = Schema.String.check(
  Schema.isMaxLength(100),
  Schema.isPattern(/^(?!v\d)[A-Za-z][\w.-]*$/u)
).annotate({
  description:
    "The tag people install by. latest is what npm install takes when nobody names one; use another, such as next, for a pre-release.",
});

export const accountStatus = defineFunction({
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
  description:
    "Lists the packages one npm account can reach, and whether it may publish each or only read it.",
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

const Release = Schema.Struct({
  access: Schema.optionalKey(
    Schema.Literals(["public", "restricted"]).annotate({
      description:
        "Who may install a scoped package, all its versions: npm changes an existing package to what this says. Left out, an existing package stays as it is and a new one is restricted.",
    })
  ),
  account,
  file: Schema.Struct({
    bucket: Schema.String.check(Schema.isMinLength(1)),
    key: Schema.String.check(Schema.isMinLength(1)),
  }).annotate({
    description:
      "The .tgz that npm pack made, in iii's storage worker (put it there with storage::presignUrl). At most 10 MiB.",
  }),
  integrity: Schema.String.check(
    Schema.isPattern(/^sha512-[A-Za-z0-9+/]{86}==$/u)
  ).annotate({
    description:
      "The file's integrity as npm pack --json prints it (sha512-…), so what goes out is exactly the file that was approved.",
  }),
  package: PackageName,
  tag: Tag,
  version: Version,
});
const ReleaseFailure = Schema.Union([
  Failure,
  PackageRefused,
  NeedsPersonApproval,
]);

const PUBLISH = "npm::packages::publish";
export const publishPackage = defineFunction({
  approvalDescribe: describeId({ id: PUBLISH }),
  description:
    "Publishes one version of a package to npm from a .tgz in storage. Everyone who can install the package gets it, and a version number can never be used twice, so it runs only after the person approves exactly this call. ServiceRefused with status 401 means the token was made without Bypass two-factor authentication; 403 that the version exists already or the token may not write this package; code E_STAGE_REQUIRED that the token may only stage: use npm::packages::stage.",
  error: ReleaseFailure,
  id: PUBLISH,
  input: Release,
  onBehalf: "sends",
  output: Schema.Struct({
    name: Schema.String,
    tag: Schema.String,
    url: Schema.String,
    version: Schema.String,
  }),
});
export const describePublish = describeContract(publishPackage);

const STAGE = "npm::packages::stage";
export const stagePackage = defineFunction({
  approvalDescribe: describeId({ id: STAGE }),
  description:
    "Hands one version of a package to npm without releasing it: a maintainer releases it on npmjs.com with their two-factor code. For a token that may not publish directly. A name new to npm becomes publicly visible at once, with an empty placeholder version. It runs only after the person approves exactly this call.",
  error: ReleaseFailure,
  id: STAGE,
  input: Release,
  onBehalf: "sends",
  output: Schema.Struct({
    name: Schema.String,
    stage_id: Schema.String,
    version: Schema.String,
  }),
});
export const describeStage = describeContract(stagePackage);

const SET_TAG = "npm::tags::set";
export const setTag = defineFunction({
  approvalDescribe: describeId({ id: SET_TAG }),
  description:
    "Points a package's tag at one of its published versions; moving latest changes what everyone installs. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: SET_TAG,
  input: Schema.Struct({
    account,
    package: PackageName,
    tag: Tag,
    version: Version,
  }),
  onBehalf: "sends",
  output: Schema.Struct({ tag: Schema.String, version: Schema.String }),
});
export const describeSetTag = describeContract(setTag);

const REMOVE_TAG = "npm::tags::remove";
export const removeTag = defineFunction({
  approvalDescribe: describeId({ id: REMOVE_TAG }),
  description:
    "Removes a tag from a package; its versions stay. npm keeps latest, which can only be moved. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: REMOVE_TAG,
  input: Schema.Struct({ account, package: PackageName, tag: Tag }),
  onBehalf: "sends",
  output: Schema.Struct({ removed: Schema.Literal(true) }),
});
export const describeRemoveTag = describeContract(removeTag);

const DEPRECATE = "npm::packages::deprecate";
export const deprecatePackage = defineFunction({
  approvalDescribe: describeId({ id: DEPRECATE }),
  description:
    "Marks one version of a package as deprecated, or lifts that: everyone who installs it sees the message, and it can still be installed. It runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, PackageRefused, NeedsPersonApproval]),
  id: DEPRECATE,
  input: Schema.Struct({
    account,
    message: Schema.String.check(Schema.isMaxLength(1024)).annotate({
      description:
        "What people who install it read, such as Use 2.0.0 instead. Empty lifts the deprecation.",
    }),
    package: PackageName,
    version: Version,
  }),
  onBehalf: "sends",
  output: Schema.Struct({ deprecated: Schema.Boolean }),
});
export const describeDeprecate = describeContract(deprecatePackage);
