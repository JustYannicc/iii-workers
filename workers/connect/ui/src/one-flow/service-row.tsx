// One service's row and its accounts, the same for every service: one button to add an account, and
// for each account its state, the one thing to press where it does not work, and one menu.
import { Button } from "console-blocks/ui/button";
import { PlusIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { AccountLine, OfferLine } from "./account-line.tsx";
import type { AheadAt } from "./ahead.ts";
import type { Check } from "./check-now.tsx";
import type { MenuEntry } from "./flow.ts";
import type { Account, Service } from "./service.ts";

/** Whether there is another account of the same way in, so that one of them is the default. */
const hasSiblings = (
  accounts: readonly Account[],
  { through }: Account
): boolean =>
  accounts.filter((each) => each.through?.id === through?.id).length > 1;

/** Whether the accounts that have a line of their own came through several ways. */
const hasSeveralWays = (accounts: readonly Account[]): boolean =>
  new Set(accounts.map(({ through }) => through?.id)).size > 1;

export const ServiceRow = ({
  accounts,
  beside,
  single,
  busy = false,
  children,
  checkOf,
  heading,
  locked = false,
  logo,
  now,
  onAdd,
  onFix,
  onGive,
  onKept,
  onMenu,
  onOffer,
  onOwnBrowserOf,
  service,
  without,
}: {
  readonly accounts: readonly Account[];
  /** Whether an account is being added already: no second one until the lists have it. */
  readonly busy?: boolean;
  readonly single?: boolean;
  readonly beside?: string | undefined;
  /** Under the row's name, such as a sign-in that waits beside the page. */
  readonly children?: ReactNode;
  /** What Check now asks for an account. */
  readonly checkOf?: ((account: Account) => Check | undefined) | undefined;
  /** What it is called where its service has a row above it already. */
  readonly heading?: string | undefined;
  /** Whether its list is not this visit's yet: nothing that changes something can be pressed. */
  readonly locked?: boolean | undefined;
  readonly logo: ReactNode;
  readonly now: number;
  readonly onAdd: () => void;
  readonly onFix: (account: Account) => void;
  /** Opens what a worker asked for ahead; only an account connect keeps has such. */
  readonly onGive?: ((account: Account, at: AheadAt) => void) | undefined;
  /** Asks about the sign-in kept beside an account's own; only a website has one. */
  readonly onKept?: ((account: Account) => void) | undefined;
  readonly onMenu: (account: Account, entry: MenuEntry) => void;
  /** Signs in to a website for an account; only where one belongs to an app. */
  readonly onOffer?: (account: Account, website: Service) => void;
  /** Hands over the sign-in of the person's own browser for an account that needs one. */
  readonly onOwnBrowserOf?: (account: Account) => (() => void) | undefined;
  readonly service: Service;
  /** What of the service works without an account: first, and under it the account it can have. */
  readonly without?: Account | undefined;
}) => {
  const called = heading ?? service.name;
  // One signed in through another service's app is added there, in the same press.
  const adds =
    single !== true && service.appElsewhere !== true && service.unread !== true;
  const offersFirst = adds && without !== undefined && accounts.length === 0;
  const add = {
    label: `Add account for ${called}`,
    off: busy || locked || service.blocked !== undefined,
  };
  const lineOf = (account: Account, partOf?: Account): ReactElement => {
    const isPart = partOf !== undefined;
    return (
      <AccountLine
        account={account}
        check={account === without ? { without: true } : checkOf?.(account)}
        isPart={isPart}
        ownName={
          isPart && account.nameless !== true && account.name !== partOf.name
            ? account.name
            : undefined
        }
        // Calls name the app's account, so which of its websites is the default says nothing.
        movesDefault={
          !isPart &&
          account.isDefault !== true &&
          hasSiblings(accounts, account)
        }
        key={`${account.through?.id ?? ""}/${account.id}`}
        locked={locked}
        now={now}
        onFix={() => {
          onFix(account);
        }}
        onGive={(at) => {
          onGive?.(account, at);
        }}
        onKept={() => {
          onKept?.(account);
        }}
        onMenu={(entry) => {
          onMenu(account, entry);
        }}
        onOffer={(website) => {
          onOffer?.(account, website);
        }}
        onOwnBrowser={onOwnBrowserOf?.(account)}
        service={service}
        showsDefault={
          !isPart &&
          account.isDefault === true &&
          hasSiblings(accounts, account)
        }
        showsWay={
          hasSeveralWays(accounts) ||
          (account.through !== undefined && account.through.id !== service.id)
        }
      >
        {account.parts?.map((part) => lineOf(part, account))}
      </AccountLine>
    );
  };
  return (
    <section className="flex gap-3 border-t py-4 text-sm wrap-anywhere first:border-t-0">
      {logo}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          <h3 className="font-medium">{called}</h3>
          {beside !== undefined && (
            <span className="text-muted-foreground text-xs">{beside}</span>
          )}
          {adds && !offersFirst && (
            <Button
              aria-label={add.label}
              className="ml-auto"
              disabled={add.off}
              onClick={onAdd}
              size="sm"
              variant="outline"
            >
              <PlusIcon aria-hidden data-icon="inline-start" />
              Add account
            </Button>
          )}
        </div>
        {service.blocked !== undefined && (
          <p className="text-muted-foreground text-pretty">{service.blocked}</p>
        )}
        {service.note !== undefined && (
          <p className="text-muted-foreground text-pretty">{service.note}</p>
        )}
        {children}
        {(without !== undefined || accounts.length > 0) && (
          <ul className="rounded-xl border px-3">
            {without !== undefined && lineOf(without)}
            {offersFirst && (
              <OfferLine
                adds={
                  service.onlyFor === undefined
                    ? undefined
                    : `For ${service.onlyFor}.`
                }
                label={add.label}
                name={`${called} account`}
                off={add.off}
                onOffer={onAdd}
                words="Add account"
              />
            )}
            {accounts.map((account) => lineOf(account))}
          </ul>
        )}
      </div>
    </section>
  );
};
