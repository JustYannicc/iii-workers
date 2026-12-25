import { Private } from "iii-effect-ui/react";

import { accountEmail, accountTag } from "./account-name.ts";

/**
 * Whose account it is: the email covered until somebody points at it, and beside it the tag, which
 * tells it from every other and stays readable. Without an email its label, and the tag where
 * another account has the same one.
 */
export const AccountTitle = ({
  account,
  alike = false,
  className,
}: {
  readonly account: {
    readonly index: string;
    readonly label: string;
    readonly email?: string;
  };
  /** Another account beside it has the same name. */
  readonly alike?: boolean;
  readonly className: string;
}) => {
  const email = accountEmail(account);
  const tag = accountTag(account);
  return (
    <>
      <span className={className}>
        {email === undefined ? (
          account.label
        ) : (
          <Private of={tag} room="long" value={email} what="email" />
        )}
      </span>
      {(alike || email !== undefined) && (
        <span className="gateway-ui-quiet">{tag}</span>
      )}
    </>
  );
};
