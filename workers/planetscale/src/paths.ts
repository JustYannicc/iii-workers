// Where each thing lives in PlanetScale's API, with every name passed through encodeURIComponent.
const encoded = (parts: readonly (string | number)[]) =>
  parts.map((part) => encodeURIComponent(part)).join("/");

interface InOrganization {
  readonly organization: string;
}
interface InDatabase extends InOrganization {
  readonly database: string;
}
interface OnBranch extends InDatabase {
  readonly branch: string;
}

export const organizations = () => "/v1/organizations";
export const organizationOf = ({ organization }: InOrganization) =>
  `/v1/${encoded(["organizations", organization])}`;
export const clusterSizes = (where: InOrganization) =>
  `${organizationOf(where)}/cluster-size-skus`;
export const databases = (where: InOrganization) =>
  `${organizationOf(where)}/databases`;
export const databaseOf = (where: InDatabase) =>
  `${databases(where)}/${encoded([where.database])}`;
export const branches = (where: InDatabase) => `${databaseOf(where)}/branches`;
export const branchOf = (where: OnBranch) =>
  `${branches(where)}/${encoded([where.branch])}`;
/** Something under a branch, such as metrics/instant or roles/<id>. */
export const underBranch = (where: OnBranch, ...rest: readonly string[]) =>
  `${branchOf(where)}/${encoded(rest)}`;
export const deployRequests = (where: InDatabase) =>
  `${databaseOf(where)}/deploy-requests`;
export const deployRequestOf = (where: InDatabase, number: number) =>
  `${deployRequests(where)}/${encoded([number])}`;
