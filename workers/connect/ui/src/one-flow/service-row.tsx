// One service's row and its accounts, the same for every service: one button to add an account, and
// for each account its state, the one thing to press where it does not work, and one menu.
import { Button } from "console-blocks/ui/button";
import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { AccountLine } from "./account-line.tsx";
import type { Check } from "./check-now.tsx";
import type { MenuEntry } from "./flow.ts";
import type { Account, Service } from "./service.ts";

/** Whether there is another account of the same way in, so that one of them is the default. */
const hasSiblings = (
  accounts: readonly Account[],
  { through }: Account
): boolean =>
  accounts.filter((each) => each.through?.id === through?.id).length > 1;

export const ServiceRow = ({
  accounts,
  busy = false,
  children,
  checkOf,
  heading,
  locked = false,
  logo,
  now,
  onAdd,
  onFix,
  onKept,
  onMenu,
  service,
}: {
  readonly accounts: readonly Account[];
  /** Whether an account is being added already: no second one until the lists have it. */
  readonly busy?: boolean;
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
  /** Asks about the sign-in kept beside an account's own; only a website has one. */
  readonly onKept?: ((account: Account) => void) | undefined;
  readonly onMenu: (account: Account, entry: MenuEntry) => void;
  readonly service: Service;
}) => (
  <section className="flex gap-3 border-t py-4 text-sm wrap-anywhere first:border-t-0">
    {logo}
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        <h3 className="font-medium">{heading ?? service.name}</h3>
        {/* One signed in through another service's app is added there, in the same press. */}
        {service.appElsewhere !== true && (
          <Button
            aria-label={`Add account for ${heading ?? service.name}`}
            className="ml-auto"
            disabled={busy || locked || service.blocked !== undefined}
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
      {accounts.length > 0 && (
        <ul className="rounded-xl border px-3">
          {accounts.map((account) => (
            <AccountLine
              account={account}
              check={checkOf?.(account)}
              movesDefault={
                account.isDefault !== true && hasSiblings(accounts, account)
              }
              key={`${account.through?.id ?? ""}/${account.id}`}
              locked={locked}
              now={now}
              onFix={() => {
                onFix(account);
              }}
              onKept={() => {
                onKept?.(account);
              }}
              onMenu={(entry) => {
                onMenu(account, entry);
              }}
              service={service}
              showsDefault={
                account.isDefault === true && hasSiblings(accounts, account)
              }
            />
          ))}
        </ul>
      )}
    </div>
  </section>
);
