// How the page speaks of an account while its number is covered.
import type { AwsAccount } from "../../src/contracts.ts";

/**
 * What tells an account from the others with its name: how its number ends, with as many digits as
 * it takes. `undefined` when the name alone does.
 */
export const endingOf = (
  account: AwsAccount,
  all: readonly AwsAccount[]
): string | undefined => {
  const name = account.account_name.trim();
  const others = all.filter(
    (other) =>
      other.account_id !== account.account_id &&
      other.account_name.trim() === name
  );
  if (others.length === 0) {
    return undefined;
  }
  const { account_id: id } = account;
  let digits = 4;
  while (
    digits < id.length &&
    others.some((other) => other.account_id.endsWith(id.slice(-digits)))
  ) {
    digits += 1;
  }
  return `ending in ${id.slice(-digits)}`;
};

/**
 * A failure or a refusal without what the page covers everywhere else. AWS names who asked:
 * `arn:aws:sts::<account>:assumed-role/<role>/<session>`, and the session is often an email.
 */
export const withoutDetails = (message: string): string =>
  message
    .replaceAll(/(?<=assumed-role\/[^\s/]{1,64}\/)[^\s"',;]+/gu, "…")
    .replaceAll(/[^\s"'<>,;:/]+@[^\s"'<>,;:/]+\.\p{L}{2,}/gu, "an email")
    .replaceAll(/(?<![\w-])\d{12}(?![\w-])/gu, (id) => `…${id.slice(-4)}`)
    // The worker cuts AWS's words at 300 characters, maybe within an email or an ARN's account.
    .replace(/[^\s"'<>,;:/]+@[^\s"'<>,;:/]*$/u, "an email")
    .replace(/(?<=arn:[\w-]*:[\w-]*:[\w-]*:)\d{1,11}$/u, "…");
