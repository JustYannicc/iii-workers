// Where connect keeps an account's input in iii's secrets worker, a name the page computes too (it
// hands it to the console's secrets field), so it imports nothing.

/**
 * The secret an account's input is kept under: INPUT__<SERVICE>__<ACCOUNT>__<NAME>, as the console
 * names secrets (capitals, digits and underscores), each dash written _H. A slug holds no
 * underscore, so an underscore is either a dash's _H or half of the separator, and no two inputs
 * share a name: google-admin's user-password and an account called admin-user of google differ.
 */
export const inputSecret = (service: string, account: string, input: string) =>
  ["input", service, account, input]
    .map((part) => part.toUpperCase().replaceAll("-", "_H"))
    .join("__");

/** The longest secret name the console's secrets field takes. */
export const MOST_SECRET_NAME = 128;

/** The account name whose input names are longest: 32 characters, all but the first a dash. */
const WIDEST_ACCOUNT = `a${"-".repeat(31)}`;

/** Whether an input of this service is kept under a name the console takes, for every account. */
export const fitsEveryAccount = (service: string, input: string) =>
  inputSecret(service, WIDEST_ACCOUNT, input).length <= MOST_SECRET_NAME;
