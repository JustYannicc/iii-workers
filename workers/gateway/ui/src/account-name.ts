/** A display tag is the fallback for accounts without an email address. */
export const accountName = function accountName(account: {
  readonly label: string;
  readonly email?: string;
}): string {
  const email = account.email?.trim();
  return email === undefined || email === "" ? account.label : email;
};
