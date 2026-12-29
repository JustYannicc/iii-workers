// A display name is worked out from the suite's current accounts. It is never a handle or stored.
import { isEmail } from "./identity-filter.ts";
import { isOwnLabel } from "./own-label.ts";

interface Row {
  readonly account: string;
  readonly connected_at: string;
  readonly identity: {
    readonly email?: string;
    readonly id: string;
    readonly name: string;
  };
  readonly named?: boolean;
  readonly title?: string;
  /** What they gave beside a key the service takes only with it, such as their email. */
  readonly user?: string;
}

const PROVISIONAL = /^new-[0-9a-f]{8}$/u;

/** Whether the person chose the account's name: never connect's own, even typed into its form. */
export const isNamed = (record: Pick<Row, "account" | "named">): boolean =>
  record.named === true && !isOwnLabel(record.account);

/**
 * The person's email at the service: the one it says, its name for them where that is one, or the
 * one they gave beside their key.
 */
export const emailOf = ({
  identity: { email, name },
  user,
}: Pick<Row, "identity" | "user">): string | undefined =>
  [email, name, user].find((each) => each !== undefined && isEmail(each));

/** What the person calls it: the title they gave it, else the label they chose as they made it. */
export const titleOf = (record: Row): string | undefined =>
  record.title ?? (isNamed(record) ? record.account : undefined);

const preferred = <A extends Row>(
  record: A,
  placeholder: (row: A) => boolean
) => {
  const title = titleOf(record);
  if (title !== undefined) {
    return title;
  }
  const { name } = record.identity;
  const email = emailOf(record);
  if (email !== undefined) {
    return email;
  }
  if (
    placeholder(record) ||
    name.trim() === "" ||
    PROVISIONAL.test(name) ||
    name.startsWith("secret://")
  ) {
    return;
  }
  return name;
};

/** Number only accounts that need the suite name, independent of list order and filtering. */
export const displayName = <A extends Row>(
  record: A,
  suiteAccounts: readonly A[],
  suiteName: string,
  placeholder: (row: A) => boolean
): string =>
  numberedName(record, suiteAccounts, suiteName, (row) =>
    preferred(row, placeholder)
  );

export const numberedName = <A extends Row>(
  record: A,
  suiteAccounts: readonly A[],
  suiteName: string,
  nameOf: (row: A) => string | undefined
): string => {
  const name = nameOf(record);
  if (name !== undefined) {
    return name;
  }
  const earlier = suiteAccounts.filter(
    (other) =>
      (other.connected_at < record.connected_at ||
        (other.connected_at === record.connected_at &&
          other.account < record.account)) &&
      nameOf(other) === undefined
  );
  return earlier.length === 0
    ? suiteName
    : `${suiteName} ${earlier.length + 1}`;
};
