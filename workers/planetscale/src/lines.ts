// The lines a person approves for a branch: every name whole, since two may differ only at the end.
import { approvalLine, exact, line, nothing, own } from "person-approval/line";

interface InDatabase {
  readonly account?: string | undefined;
  readonly database: string;
  readonly organization: string;
}

const databaseOf = ({ database, organization }: InDatabase) =>
  line`the PlanetScale database ${exact(database)} of ${exact(organization)}`;

export const createBranchLine = (
  input: InDatabase & {
    readonly name: string;
    readonly parent_branch?: string | undefined;
    readonly region?: string | undefined;
  }
) =>
  approvalLine(
    line`Create the branch ${exact(input.name)} of ${databaseOf(input)}, from ${input.parent_branch === undefined ? own("its default branch") : exact(input.parent_branch)}${input.region === undefined ? nothing : line`, in ${exact(input.region)}`}. PlanetScale may bill it until it is deleted`,
    { account: input.account }
  );

export const deleteBranchLine = (
  input: InDatabase & { readonly branch: string; readonly production: boolean }
) =>
  approvalLine(
    line`Delete the ${input.production ? own("PRODUCTION") : own("development")} branch ${exact(input.branch)} of ${databaseOf(input)} for good, with its data and access to its backups, for everyone who uses it`,
    { account: input.account }
  );
