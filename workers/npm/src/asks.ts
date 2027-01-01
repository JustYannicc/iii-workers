// What the functions that ask the person take, each with the line they read before it runs. A line
// has 256 characters: a deprecation's message is cut in it, with how long it is, and a name never is.
import { serviceContract } from "connect/service-contract";
import * as Schema from "effect/Schema";
import {
  approvalLine,
  asked,
  bare,
  cutSized,
  exact,
  line,
  own,
  shorter,
} from "person-approval/line";

export const named = { id: "npm", name: "npm" } as const;
export const { account, Failure } = serviceContract(named);

/** A package's name; npm allows 214 characters, the scope included. */
export const PackageName = Schema.String.check(
  Schema.isMaxLength(214),
  Schema.isPattern(/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u)
).annotate({
  description: "The package's name, with its scope, such as @scope/name.",
});

/** One exact version: digits, then a pre-release part. npm drops a build part (+…), so none. */
export const Version = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u)
).annotate({ description: "One exact version, such as 1.4.0." });

/** npm refuses a tag that reads as a version, so one starts with a letter and is not `v1`. */
export const Tag = Schema.String.check(
  Schema.isMaxLength(100),
  Schema.isPattern(/^(?!v\d)[A-Za-z][\w.-]*$/u)
).annotate({
  description:
    "The tag people install by. latest is what npm install takes when nobody names one; use another, such as next, for a pre-release.",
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
      "The .tgz that npm pack made, in iii's storage worker (put it there with storage::presignUrl), in the bucket NPM_BUCKET names in this worker's environment, files unless set. Any other is refused. At most 10 MiB, and 100 MiB unpacked.",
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
type ReleaseInput = typeof Release.Type;

const isScoped = (name: string) => name.startsWith("@");

/** Who gets it. npm applies an access named on a release to the whole package, old versions too. */
const audience = ({ access, package: name }: ReleaseInput) => {
  if (!isScoped(name)) {
    return own("public, for everyone");
  }
  if (access === undefined) {
    return shorter(
      own("with the access the package has (a new one is restricted)"),
      own("with the package's access (a new one: restricted)"),
      own("access as it is (a new one: restricted)")
    );
  }
  return access === "public"
    ? shorter(
        own("making the whole package public, its older versions too"),
        own("making the package PUBLIC, older versions too"),
        own("PUBLIC, older versions too")
      )
    : shorter(
        own(
          "restricting the whole package to people with access, its older versions too"
        ),
        own(
          "restricting the package to people with access, older versions too"
        ),
        own("RESTRICTED, older versions too")
      );
};

/** What no approval helps: npm keeps no package without a scope to some people. */
const notRestrictable = ({ access, package: name }: ReleaseInput) =>
  access === "restricted" && !isScoped(name)
    ? "only a package with a scope can be restricted"
    : undefined;

const LONG_NAMES =
  "the names are too long for one line: publish it yourself with npm publish";

export const publishAsk = asked(
  Release,
  (input) =>
    approvalLine(
      line`Publish ${bare(input.package)} ${bare(input.version)} ${shorter(own("to npm from a file in storage"), own("to npm from storage"))} under the tag ${exact(input.tag)}, ${audience(input)}. ${shorter(own("This version number can never be used again"), own("The number can never be used again"))}`,
      { account: input.account }
    ),
  notRestrictable,
  LONG_NAMES
);
export const stageAsk = asked(
  Release,
  (input) =>
    approvalLine(
      line`Stage ${bare(input.package)} ${bare(input.version)} ${shorter(own("on npm from a file in storage"), own("on npm from storage"))} for the tag ${exact(input.tag)}, ${audience(input)}. You release it on npmjs.com. ${shorter(own("If the name is new, it is public at once, with an empty version"), own("A new name is public at once, with an empty version"))}`,
      { account: input.account }
    ),
  notRestrictable,
  LONG_NAMES
);

export const setTagAsk = asked(
  Schema.Struct({ account, package: PackageName, tag: Tag, version: Version }),
  (input) =>
    approvalLine(
      line`Point the tag ${exact(input.tag)} of ${bare(input.package)} at ${bare(input.version)} on npm${shorter(own(", so whoever installs by that tag gets it"), own(": who installs by it gets that"))}`,
      { account: input.account }
    ),
  undefined,
  "the names are too long for one line: move it yourself with npm dist-tag add"
);

export const removeTagAsk = asked(
  Schema.Struct({ account, package: PackageName, tag: Tag }),
  (input) =>
    approvalLine(
      line`Remove the tag ${exact(input.tag)} from ${bare(input.package)} on npm`,
      { account: input.account }
    ),
  undefined,
  "the names are too long for one line: remove it yourself with npm dist-tag rm"
);

export const deprecateAsk = asked(
  Schema.Struct({
    account,
    message: Schema.String.check(Schema.isMaxLength(1024)).annotate({
      description:
        "What people who install it read, such as Use 2.0.0 instead. Empty lifts the deprecation.",
    }),
    package: PackageName,
    version: Version,
  }),
  (input) =>
    approvalLine(
      input.message === ""
        ? line`Lift the deprecation of ${bare(input.package)} ${bare(input.version)} on npm`
        : line`Deprecate ${bare(input.package)} ${bare(input.version)} on npm${shorter(own(". Whoever installs it reads"), own(", saying"))} ${cutSized(input.message)}`,
      { account: input.account }
    ),
  undefined,
  "the names are too long for one line: do it yourself with npm deprecate"
);
