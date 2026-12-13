// Where each thing lives in PlanetScale's API: a path template and the names connect fills it in
// with, so an organization's, database's or branch's name never reaches a span in a path.

/** Where a request goes: a template, and the values connect fills its placeholders with. */
export interface At {
  readonly path: string;
  readonly params?: Readonly<Record<string, string | number | undefined>>;
}

interface InOrganization {
  readonly organization: string;
}
interface InDatabase extends InOrganization {
  readonly database: string;
}
interface OnBranch extends InDatabase {
  readonly branch: string;
}

const ORGANIZATIONS = "/v1/organizations";
const ORGANIZATION = `${ORGANIZATIONS}/{organization}`;
const DATABASE = `${ORGANIZATION}/databases/{database}`;
const BRANCH = `${DATABASE}/branches/{branch}`;

export const organizations = (): At => ({ path: ORGANIZATIONS });
export const organizationOf = ({ organization }: InOrganization): At => ({
  params: { organization },
  path: ORGANIZATION,
});
export const clusterSizes = ({ organization }: InOrganization): At => ({
  params: { organization },
  path: `${ORGANIZATION}/cluster-size-skus`,
});
export const databases = ({ organization }: InOrganization): At => ({
  params: { organization },
  path: `${ORGANIZATION}/databases`,
});
export const databaseOf = ({ database, organization }: InDatabase): At => ({
  params: { database, organization },
  path: DATABASE,
});
export const branches = ({ database, organization }: InDatabase): At => ({
  params: { database, organization },
  path: `${DATABASE}/branches`,
});
export const branchOf = ({ branch, database, organization }: OnBranch): At => ({
  params: { branch, database, organization },
  path: BRANCH,
});
/** Something under a branch, such as metrics/instant, or one of them by its id, such as a role. */
export const underBranch = (
  { branch, database, organization }: OnBranch,
  what: string,
  id?: string
): At => ({
  params: { branch, database, id, organization },
  path: `${BRANCH}/${what}${id === undefined ? "" : "/{id}"}`,
});
export const deployRequests = ({ database, organization }: InDatabase): At => ({
  params: { database, organization },
  path: `${DATABASE}/deploy-requests`,
});
export const deployRequestOf = (where: InDatabase, number: number): At => ({
  params: {
    database: where.database,
    number,
    organization: where.organization,
  },
  path: `${DATABASE}/deploy-requests/{number}`,
});
