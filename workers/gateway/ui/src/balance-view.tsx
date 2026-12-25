import { Card } from "@iii-dev/console-ui";

// "Where new conversations go": per lab, how it is run, each account's share with the weight the
// proxy has and the reason in plain words, and when it was worked out. No controls: the mode is a
// setting.
import { accountName } from "./account-name.ts";
import {
  MODE_LABELS,
  proxyWeightText,
  reasonText,
  workedOutText,
} from "./balance.ts";
import { InlineError, LabTile, ToneChip } from "./bits.tsx";
import { byLab } from "./enough.ts";
import { labName, percentText } from "./format.ts";
import { limitsRead } from "./limits.ts";
import type { Account, BalanceExplain, BalanceVendor } from "./types.ts";

type When = (at: string) => string;

/** A thin bar of an account's share; the share is no level, so it has one colour. */
const ShareBar = ({ share, label }: { share: number; label: string }) => {
  const percent = Math.round(Math.max(0, Math.min(1, share)) * 100);
  return (
    <div className="gateway-ui-meter gateway-ui-share-bar gateway-meter">
      <meter aria-label={label} min={0} max={100} value={percent} />
      <span aria-hidden="true" style={{ width: `${percent}%` }} />
    </div>
  );
};

const Vendor = ({
  vendor,
  accounts,
  accountsOld,
  now,
  when,
}: {
  vendor: BalanceVendor;
  accounts: readonly Account[];
  accountsOld: boolean;
  now: number;
  when: When;
}) => {
  const name = labName(vendor.kind);
  return (
    <Card className="gateway-ui-balance">
      <div className="gateway-ui-balance-head">
        <div className="gateway-ui-lab">
          <LabTile lab={vendor.kind} name={name} size="small" />
          <span className="gateway-ui-lab-name">{name}</span>
        </div>
        <ToneChip tone="muted">{MODE_LABELS[vendor.mode]}</ToneChip>
        <span className="gateway-ui-quiet">
          {workedOutText(vendor, now, when)}
        </span>
      </div>
      {vendor.mode === "off" ? (
        <p className="gateway-ui-quiet gateway-ui-balance-note">
          Not worked out: its mode is off.
        </p>
      ) : (
        <ul className="gateway-ui-balance-list">
          {vendor.accounts.map((account) => {
            const current = accounts.find(
              (entry) => entry.index === account.index
            );
            const displayName = accountName(current ?? account);
            return (
              <li className="gateway-ui-balance-row" key={account.index}>
                <span className="gateway-ui-account-name">{displayName}</span>
                <div className="gateway-ui-balance-share">
                  <span className="gateway-ui-big">
                    {percentText(account.share)}
                  </span>
                  <ShareBar
                    label={`${displayName} share`}
                    share={account.share}
                  />
                </div>
                <span className="gateway-ui-quiet">
                  {proxyWeightText(account, accountsOld ? undefined : current)}
                </span>
                <span className="gateway-ui-balance-why">
                  {reasonText(
                    account,
                    vendor.even,
                    now,
                    when,
                    limitsRead(vendor.kind)
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
};

const SUBTITLE = "Proposed shares and current proxy weights";

export const BalanceSection = ({
  explain,
  accounts,
  accountsOld,
  error,
  now,
  when,
}: {
  explain: BalanceExplain | null;
  accounts: readonly Account[];
  /** The accounts are from an earlier visit: the weights are the ones read with the shares. */
  accountsOld: boolean;
  error: string | null;
  now: number;
  when: When;
}) => (
  <section
    aria-labelledby="gateway-balance-heading"
    className="gateway-ui-section"
  >
    <div className="gateway-ui-section-head">
      <h2 id="gateway-balance-heading">Where new conversations go</h2>
      <span className="gateway-ui-quiet">{SUBTITLE}</span>
    </div>
    {explain === null && error !== null && (
      <InlineError message={`Couldn't read the balancer: ${error}`} />
    )}
    {explain !== null && error !== null && (
      <InlineError message={`Couldn't update the balancer: ${error}`} />
    )}
    {explain?.issue !== undefined && <InlineError message={explain.issue} />}
    {explain?.issue === undefined && explain?.vendors.length === 0 && (
      <p className="gateway-ui-quiet">
        Not worked out yet: the next turn through the front door works it out.
      </p>
    )}
    {explain?.vendors
      .toSorted((a, b) => byLab(a.kind, b.kind))
      .map((vendor) => (
        <Vendor
          accounts={accounts}
          accountsOld={accountsOld}
          key={vendor.kind}
          now={now}
          vendor={vendor}
          when={when}
        />
      ))}
  </section>
);
