/** A display tag is the fallback for accounts without an email address. */
export const accountName = function accountName(account: {
  readonly label: string;
  readonly email?: string;
}): string {
  const email = account.email?.trim();
  return email === undefined || email === "" ? account.label : email;
};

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
