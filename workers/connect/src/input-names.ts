// Where connect keeps an account's input in iii's secrets worker. The name is connect's own: no page
// shows it.

const under = (...parts: readonly string[]) =>
  parts.map((part) => part.toUpperCase().replaceAll("-", "_H")).join("__");

/**
 * The secret an account's input is kept under: INPUT__<SERVICE>__<ACCOUNT>__<NAME>, as the console
 * names secrets (capitals, digits and underscores), each dash written _H. A slug holds no
 * underscore, so an underscore is either a dash's _H or half of the separator, and no two inputs
 * share a name: google-admin's user-password and an account called admin-user of google differ.
 */
export const inputSecret = (service: string, account: string, input: string) =>
  under("input", service, account, input);

/** What the name of every input given for one person starts with. */
export const AHEAD = "INPUTFOR__";

/** The secret an input given for one person is kept under (inputs-ahead.ts). */
export const aheadSecret = (service: string, account: string, input: string) =>
  under("inputfor", service, account, input);

/** The longest secret name iii's console takes. */
export const MOST_SECRET_NAME = 128;

/** The account name whose input names are longest: 32 characters, all but the first a dash. */
const WIDEST_ACCOUNT = `a${"-".repeat(31)}`;

/** Whether an input of this service is kept under a name the console takes, for every account. */
export const fitsEveryAccount = (
  service: string,
  input: string,
  isForOne = false
) =>
  (isForOne ? aheadSecret : inputSecret)(service, WIDEST_ACCOUNT, input)
    .length <= MOST_SECRET_NAME;
