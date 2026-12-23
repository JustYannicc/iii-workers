// What every item this worker makes holds, whichever way it reaches 1Password.

/** The field that holds the value: a Password item's own. */
export const FIELD = "password";

export const NOTES =
  "Kept by iii's secrets worker through the onepassword worker. Change the value with secrets::set: a rotation makes a new item and deletes this one.";

/** The tag on every item this worker creates; it reads, replaces and deletes only those. */
export const TAG = "iii-secret";
