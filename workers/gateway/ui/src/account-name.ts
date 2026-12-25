/** The email its owner signed in with, where the vendor says it. */
export const accountEmail = ({
  email,
}: {
  readonly email?: string;
}): string | undefined => {
  const trimmed = email?.trim();
  return trimmed === "" ? undefined : trimmed;
};

/** What two readings of one account have in common. The page shows it through `AccountTitle` only. */
export const accountName = (account: {
  readonly label: string;
  readonly email?: string;
}): string => accountEmail(account) ?? account.label;

/**
 * What tells an account from every other, whatever its name: its label, with the start of its
 * index where the label does not hold it. A person can give two accounts one label.
 */
export const accountTag = ({
  index,
  label,
}: {
  readonly index: string;
  readonly label: string;
}): string => {
  const start = index.slice(0, 6);
  return label.includes(start) ? label : `${label} (${start})`;
};

/** An account where its email doesn't belong: spoken aloud, in a label, in a message of the page. */
export const nameWithoutEmail = (account: {
  readonly index: string;
  readonly label: string;
  readonly email?: string;
}): string =>
  accountEmail(account) === undefined ? account.label : accountTag(account);

/**
 * The account in a question before something is removed or used up: its email and its tag, since
 * nobody should have to guess there. `live`: on a stream or a shared screen only its tag.
 */
export const nameInQuestion = (
  account: {
    readonly index: string;
    readonly label: string;
    readonly email?: string;
  },
  live: boolean
): string => {
  const email = accountEmail(account);
  const tag = accountTag(account);
  return email === undefined || live ? tag : `${email}, ${tag}`;
};
