// Organizational units: the tree users and devices sit in, which policies follow.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/orgunits
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  administers,
  asks,
  Before,
  changesSomething,
  HANDS_BACK,
  never,
  showsWhole,
} from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import {
  createOrgUnitLine,
  deleteOrgUnitLine,
  updateOrgUnitLine,
} from "./lines/workspace.ts";
import {
  account,
  act,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  reads,
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead, replaced } from "./there.ts";

export const OrgUnit = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  name: Schema.String,
  orgUnitId: Schema.String,
  orgUnitPath: Schema.String,
  parentOrgUnitId: Schema.optionalKey(Schema.String),
  parentOrgUnitPath: Schema.optionalKey(Schema.String),
});

/** An org unit by its full path, such as /Sales/EMEA, or by id, as id:03ph8a2z1enx4lx. */
export const OrgUnitRef = Schema.String.check(
  Schema.isPattern(
    /^(?!.*(?:^|\/)\.+(?:\/|$))(?:id:[A-Za-z0-9_-]+|(?:\/[^/]+)+)$/u
  )
).annotate({
  description:
    "An org unit's full path, such as /Sales/EMEA, or its id as id:<orgUnitId>.",
});

/** Google makes an underscore of a slash in a name, so the person would read another one. */
const Name = Schema.String.check(
  Schema.makeFilter((name: string) =>
    name.includes("/")
      ? "an org unit's name has no slash: Google would make it an underscore"
      : true
  )
).annotate({ description: "Its name alone, without a slash." });

const isPath = Schema.makeFilter((ref: string) =>
  ref.startsWith("/")
    ? true
    : "an org unit goes by its full path here, such as /Sales/EMEA: the person who approves the call cannot read an id"
);

/** The path alone, for what a person approves: an id says nothing to them. */
export const OrgUnitPath = OrgUnitRef.check(isPath).annotate({
  description: "An org unit's full path, such as /Sales/EMEA. Not its id.",
});

/** The same where something is put, which can be the top one too. */
export const OrgUnitPlace = Schema.String.check(
  isPath,
  Schema.isPattern(/^(?!.*\/\.+(?:\/|$))\/(?:[^/]+(?:\/[^/]+)*)?$/su)
).annotate({
  description:
    "An org unit's full path, such as /Sales/EMEA, or / for the top one. Not its id.",
});

export const listOrgUnits = defineFunction({
  title: "List organizational units",
  ...reads,
  description:
    "Lists the org units of the Workspace: under one unit, or all of them.",
  error: Failure,
  id: "google-admin::org-units::list",
  input: Schema.Struct({
    account,
    under: Schema.optionalKey(OrgUnitRef),
    which: Schema.optionalKey(
      Schema.Literals(["all", "children", "allIncludingParent"]).annotate({
        description:
          "all (every level below, the default), children (one level), or allIncludingParent.",
      })
    ),
  }),
  output: Schema.Struct({ org_units: Schema.Array(OrgUnit) }),
});

export const getOrgUnit = defineFunction({
  title: "Show an organizational unit",
  ...reads,
  description: "Reads one org unit by path or id.",
  error: Failure,
  id: "google-admin::org-units::get",
  input: Schema.Struct({ account, org_unit: OrgUnitRef }),
  output: OrgUnit,
});

export const createOrgUnit = defineFunction({
  title: "Create an organizational unit",
  ...asks(
    "google-admin::org-units::create",
    "Creates an org unit under a parent, empty at first."
  ),
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Name,
    parent: OrgUnitPlace,
  }).check(showsWhole(createOrgUnitLine)),
  output: OrgUnit,
});
export const describeCreateOrgUnit = describeContract(createOrgUnit);

export const updateOrgUnit = defineFunction({
  title: "Change an organizational unit",
  ...asks(
    "google-admin::org-units::update",
    `Renames an org unit or changes its description. ${HANDS_BACK} Moving it is not among them: google-admin::org-units::move says why.`
  ),
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Name),
    org_unit: OrgUnitPath,
  }).check(
    showsWhole(updateOrgUnitLine),
    changesSomething(({ description, name }) => ({ description, name }))
  ),
  output: Schema.Struct({ ...OrgUnit.fields, before: Before }),
});
export const describeUpdateOrgUnit = describeContract(updateOrgUnit);

export const moveOrgUnit = defineFunction({
  title: "Move an organizational unit",
  ...administers("google-admin::org-units::move", {
    capability:
      "moving an org unit, which changes the services and settings of everybody and every device in it",
    does: "Moves an org unit under another parent.",
    instead: "Directory > Organizational units",
  }),
  input: Schema.Struct({
    account,
    org_unit: OrgUnitPath,
    parent: OrgUnitPlace,
  }),
  output: Done,
});
export const describeMoveOrgUnit = describeContract(moveOrgUnit);

export const deleteOrgUnit = defineFunction({
  title: "Delete an organizational unit",
  ...asks(
    "google-admin::org-units::delete",
    "Deletes an empty org unit for good. Google refuses while users or devices are in it, and does not say what becomes of the settings made for it. If it is where new shared drives are made, nobody can make any until that is changed."
  ),
  input: Schema.Struct({ account, org_unit: OrgUnitPath }).check(
    showsWhole(deleteOrgUnitLine)
  ),
  output: Done,
});
export const describeDeleteOrgUnit = describeContract(deleteOrgUnit);

const BASE = `${CUSTOMER}/orgunits`;

/** The unit's address: `id:` and its id, or its path without the leading slash, segment by segment. */
const of = (ref: string): Where =>
  ref.startsWith("id:")
    ? { params: { id: ref.slice("id:".length) }, path: `${BASE}/id:{id}` }
    : { params: { unit: ref.slice(1) }, path: `${BASE}/{unit*}` };

/** The org unit at the path a call names, and by its own id from then on. */
export const theOrgUnit = ({
  account: who,
  org_unit,
}: {
  readonly account?: string | undefined;
  readonly org_unit: string;
}) =>
  asRead(
    "org unit",
    { account: who, ...of(org_unit) },
    OrgUnit,
    ({ orgUnitId, orgUnitPath }) =>
      orgUnitPath === org_unit && orgUnitId.startsWith("id:")
  );

export const orgUnits = serve(
  implement(listOrgUnits, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: { orgUnitPath: input.under, type: input.which ?? "all" },
      },
      Schema.Struct({
        organizationUnits: Schema.optionalKey(Schema.Array(OrgUnit)),
      })
    ).pipe(
      Effect.flatMap((answer) => all("org_units", answer.organizationUnits))
    )
  ),
  implement(getOrgUnit, (input) =>
    ask({ account: input.account, ...of(input.org_unit) }, OrgUnit)
  ),
  implement(createOrgUnit, (input) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createOrgUnit);
      yield* takesAll(createOrgUnit, input);
      return yield* ask(
        {
          account: input.account,
          body: given({
            description: input.description,
            name: input.name,
            parentOrgUnitPath: input.parent,
          }),
          method: "POST",
          path: BASE,
        },
        OrgUnit
      );
    })
  ),
  implement(updateOrgUnit, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateOrgUnit);
      yield* takesAll(updateOrgUnit, input);
      const { found, raw } = yield* theOrgUnit(input);
      const changes = given({
        description: input.description,
        name: input.name,
      });
      const updated = yield* ask(
        {
          account: input.account,
          body: changes,
          method: "PATCH",
          ...of(found.orgUnitId),
        },
        OrgUnit
      );
      return { ...updated, before: replaced(raw, Object.keys(changes)) };
    })
  ),
  implement(
    moveOrgUnit,
    refusing(moveOrgUnit, () => never(moveOrgUnit))
  ),
  implement(deleteOrgUnit, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteOrgUnit);
      yield* takesAll(deleteOrgUnit, input);
      const { found } = yield* theOrgUnit(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...of(found.orgUnitId),
      });
    })
  ),
  describing(describeCreateOrgUnit, createOrgUnitLine),
  describing(describeUpdateOrgUnit, updateOrgUnitLine),
  describing(describeDeleteOrgUnit, deleteOrgUnitLine),
  describing(
    describeMoveOrgUnit,
    refusedLine("Move an org unit, with everybody in it")
  )
);
