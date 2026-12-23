// Why there is no login, in words for the person at the sign-in form.
export const PROBLEMS = {
  account_not_set: [
    "ACCOUNT_NOT_SET",
    "No 1Password account is chosen in iii yet. Type the login yourself.",
  ],
  app_missing: [
    "APP_MISSING",
    "iii could not reach the 1Password app on that computer. Type the login yourself.",
  ],
  caller_unknown: [
    "CALLER_LOOKUP_FAILED",
    "iii could not check who is asking. Try again.",
  ],
  ended: [
    "SIGN_IN_ENDED",
    "This took too long, so 1Password was closed again. Click the field and pick the login again.",
  ],
  logins_forbidden: [
    "LOGINS_FORBIDDEN",
    "Only the browser worker may call this function.",
  ],
  not_for_page: [
    "LOGIN_NOT_FOR_PAGE",
    "That login is not saved for this page.",
  ],
  not_unlocked: [
    "NOT_UNLOCKED",
    "1Password was not unlocked. Click the field to try again, or type the login yourself.",
  ],
  page_not_safe: [
    "PAGE_NOT_SAFE",
    "This page is not protected (https), so no saved login is offered.",
  ],
  part_missing: [
    "LOGIN_PART_MISSING",
    "That login does not hold what the form asks for.",
  ],
  unreadable: [
    "ONEPASSWORD_UNAVAILABLE",
    "1Password did not answer. Try again, or type the login yourself.",
  ],
} as const satisfies Record<string, readonly [string, string]>;

export type Problem = keyof typeof PROBLEMS;

export const failed = (problem: Problem) => {
  const [code, message] = PROBLEMS[problem];
  return { error: { code, message } };
};
