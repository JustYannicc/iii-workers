// The handlers: requests to npm's registry through connect, as npm's own command line sends them.
// Whatever others see runs only after the person approved exactly that call.
import { Effect, Schema, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  accountStatus,
  deprecatePackage,
  describeDeprecate,
  describePublish,
  describeRemoveTag,
  describeSetTag,
  describeStage,
  getPackage,
  listPackages,
  PackageRefused,
  publishPackage,
  removeTag,
  setTag,
  stagePackage,
} from "./contracts.ts";
import { documentFor } from "./package-file.ts";
import { service } from "./service.ts";

const DEFAULT_VERSIONS = 20;

export const accountStatusLive = implement(accountStatus, ({ account }) =>
  Effect.gen(function* statusOfAccount() {
    const log = yield* EvlogLogger;
    const found = yield* service.find(account);
    const status = found.key_unchecked ? "unchecked" : found.status;
    const hasCheckError = found.last_error !== undefined;
    log.set({ npm: { hasCheckError, status } });
    return {
      ...Struct.pick(found, ["account", "checked_at"]),
      has_check_error: hasCheckError,
      status,
    };
  })
);

export const listPackagesLive = implement(listPackages, ({ account }) =>
  Effect.gen(function* listing() {
    const log = yield* EvlogLogger;
    const { username } = yield* service
      .send({ account, method: "GET", path: "/-/whoami" })
      .pipe(service.as(Schema.Struct({ username: Schema.String })));
    const found = yield* service
      .send({
        account,
        method: "GET",
        params: { username },
        path: "/-/user/{username}/package",
      })
      .pipe(
        service.as(
          Schema.Record(Schema.String, Schema.Literals(["write", "read"]))
        )
      );
    const packages = Object.entries(found).map(([name, access]) => ({
      access,
      name,
    }));
    log.set({ packages: { count: packages.length } });
    return { packages };
  })
);

/** A package's own document, as far as reading it goes. */
const Packument = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  "dist-tags": Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  time: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  versions: Schema.Record(
    Schema.String,
    Schema.Struct({ deprecated: Schema.optionalKey(Schema.Unknown) })
  ),
});

/** A package's document, past npm's cache as its own command line asks for it. */
const packumentOf = (account: string | undefined, name: string) =>
  service.send({
    account,
    method: "GET",
    params: { name },
    path: "/{name}",
    query: { write: true },
  });

const isText = Schema.is(Schema.String);

type Row = (typeof getPackage.output.Type)["versions"][number];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** One version as the function answers it; npm keeps a lifted deprecation as an empty message. */
const rowOf = ({
  at,
  deprecated,
  version,
}: {
  readonly at: string;
  readonly deprecated: unknown;
  readonly version: string;
}) => {
  const row: Mutable<Row> = {
    version,
  };
  if (isText(deprecated) && deprecated !== "") {
    row.deprecated = deprecated;
  }
  if (at !== "") {
    row.published_at = at;
  }
  return row;
};

export const getPackageLive = implement(getPackage, (input) =>
  Effect.gen(function* reading() {
    const log = yield* EvlogLogger;
    const found = yield* packumentOf(input.account, input.package).pipe(
      service.as(Packument)
    );
    const publishedAt = (version: string) => {
      const at = found.time?.[version];
      return isText(at) ? at : "";
    };
    const versions = Object.entries(found.versions)
      .map(([version, { deprecated }]) => ({
        at: publishedAt(version),
        deprecated,
        version,
      }))
      .toSorted((one, other) => other.at.localeCompare(one.at));
    log.set({ package: { versions: versions.length } });
    return {
      ...Struct.pick(found, ["description", "name"]),
      tags: found["dist-tags"],
      version_count: versions.length,
      versions: versions.slice(0, input.limit ?? DEFAULT_VERSIONS).map(rowOf),
    };
  })
);

export const publishPackageLive = implement(publishPackage, (input) =>
  Effect.gen(function* publishing() {
    yield* requirePersonApproval(publishPackage);
    const body = yield* documentFor(input);
    yield* service.send({
      account: input.account,
      body,
      method: "PUT",
      params: { name: input.package },
      path: "/{name}",
    });
    return {
      name: input.package,
      tag: input.tag,
      url: `https://www.npmjs.com/package/${input.package}/v/${input.version}`,
      version: input.version,
    };
  })
);

export const stagePackageLive = implement(stagePackage, (input) =>
  Effect.gen(function* staging() {
    yield* requirePersonApproval(stagePackage);
    const body = yield* documentFor(input);
    const { stageId } = yield* service
      .send({
        account: input.account,
        body,
        method: "POST",
        params: { name: input.package },
        path: "/-/stage/package/{name}",
      })
      .pipe(service.as(Schema.Struct({ stageId: Schema.String })));
    return { name: input.package, stage_id: stageId, version: input.version };
  })
);

export const setTagLive = implement(setTag, (input) =>
  Effect.gen(function* tagging() {
    yield* requirePersonApproval(setTag);
    yield* service.send({
      account: input.account,
      body: input.version,
      method: "PUT",
      params: { name: input.package, tag: input.tag },
      path: "/-/package/{name}/dist-tags/{tag}",
    });
    return { tag: input.tag, version: input.version };
  })
);

export const removeTagLive = implement(removeTag, (input) =>
  Effect.gen(function* untagging() {
    yield* requirePersonApproval(removeTag);
    yield* service.send({
      account: input.account,
      method: "DELETE",
      params: { name: input.package, tag: input.tag },
      path: "/-/package/{name}/dist-tags/{tag}",
    });
    return { removed: true as const };
  })
);

const Loose = Schema.Record(Schema.String, Schema.Unknown);

// npm has no request for one version's message: its command line reads the package's whole
// document, changes the message and sends all of it back. The document's own revision goes with
// it, so npm refuses it (409) when somebody published in between.
export const deprecatePackageLive = implement(deprecatePackage, (input) =>
  Effect.gen(function* deprecating() {
    yield* requirePersonApproval(deprecatePackage);
    const document = yield* packumentOf(input.account, input.package).pipe(
      service.as(Loose)
    );
    const versions = yield* Effect.succeed(document.versions).pipe(
      service.as(Schema.Record(Schema.String, Loose))
    );
    const found = versions[input.version];
    if (found === undefined) {
      return yield* new PackageRefused({
        reason: "the package has no such version.",
      });
    }
    yield* service.send({
      account: input.account,
      body: {
        ...document,
        versions: {
          ...versions,
          [input.version]: { ...found, deprecated: input.message },
        },
      },
      method: "PUT",
      params: { name: input.package },
      path: "/{name}",
    });
    return { deprecated: input.message !== "" };
  })
);

const from = (account: string | undefined) =>
  account === undefined ? "the default npm account" : `npm account ${account}`;

/** Who gets it. npm applies an access named on a release to the whole package, old versions too. */
const audience = ({
  access,
  package: name,
}: typeof publishPackage.input.Type) => {
  if (!name.startsWith("@")) {
    return "public, for everyone";
  }
  if (access === undefined) {
    return "with the access the package has (a new one is restricted)";
  }
  return access === "public"
    ? "making the whole package public, its older versions too"
    : "restricting the whole package to people with access, its older versions too";
};

export const describePublishLive = implementDescription(
  describePublish,
  (input: typeof publishPackage.input.Type) =>
    `Publish ${input.package} ${input.version} to npm under the tag ${input.tag}, ${audience(input)}, from ${from(input.account)}. This version number can never be used again`
);

export const describeStageLive = implementDescription(
  describeStage,
  (input: typeof stagePackage.input.Type) =>
    `Hand ${input.package} ${input.version} to npm for the tag ${input.tag}, ${audience(input)}, from ${from(input.account)}. You release it on npmjs.com with your two-factor code; if the name is new to npm, the name and an empty version 0.0.0-stage are public at once`
);

export const describeSetTagLive = implementDescription(
  describeSetTag,
  (input: typeof setTag.input.Type) =>
    `Point the tag ${input.tag} of ${input.package} at ${input.version} on npm, from ${from(input.account)}`
);

export const describeRemoveTagLive = implementDescription(
  describeRemoveTag,
  (input: typeof removeTag.input.Type) =>
    `Remove the tag ${input.tag} from ${input.package} on npm, from ${from(input.account)}`
);

export const describeDeprecateLive = implementDescription(
  describeDeprecate,
  (input: typeof deprecatePackage.input.Type) =>
    input.message === ""
      ? `Lift the deprecation of ${input.package} ${input.version} on npm, from ${from(input.account)}`
      : `Deprecate ${input.package} ${input.version} on npm with the message "${input.message}", from ${from(input.account)}`
);
