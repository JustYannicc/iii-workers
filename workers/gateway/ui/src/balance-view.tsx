import { Card, useConfirm } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

// "Where new conversations go": per lab, how it is run, each account's share with the weight the
// proxy has and the reason in plain words, and when it was worked out. The mode is a setting; the
// one control has the proxy use the shares, or no longer.
import { accountName } from "./account-name.ts";
import {
  MODE_LABELS,
  proxyWeightText,
  reasonText,
  workedOutText,
} from "./balance.ts";
import { InlineError, LabTile, ToneChip } from "./bits.tsx";
import { byLab } from "./enough.ts";
import type { Announce } from "./focus.ts";
import { labName, percentText } from "./format.ts";
import { limitsRead } from "./limits.ts";
import { useSharesSwitch } from "./shares-switch.tsx";
import type { SharesControls } from "./shares-switch.tsx";
import { isModeOff, isSharedLab, labsSwitchedOn } from "./shares-words.ts";
import type { SharedLab } from "./shares-words.ts";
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

interface VendorProps {
  readonly vendor: BalanceVendor;
  readonly accounts: readonly Account[];
  readonly accountsOld: boolean;
  readonly now: number;
  readonly when: When;
}

const Vendor = ({
  vendor,
  accounts,
  accountsOld,
  now,
  when,
  button,
  isOn = false,
  said,
}: VendorProps & {
  /** Has the proxy use the shares, or no longer. */
  readonly button?: ReactNode;
  /** Switched on; its shares are in use unless its mode is off. */
  readonly isOn?: boolean;
  /** How that went. */
  readonly said?: ReactNode;
}) => {
  const name = labName(vendor.kind);
  const inUse = isOn && !isModeOff(vendor);
  return (
    <Card className="gateway-ui-balance">
      <div className="gateway-ui-balance-head">
        <div className="gateway-ui-lab">
          <LabTile lab={vendor.kind} name={name} size="small" />
          <span className="gateway-ui-lab-name">{name}</span>
        </div>
        <ToneChip tone={inUse ? "ok" : "muted"}>
          {inUse ? "In use" : MODE_LABELS[vendor.mode]}
        </ToneChip>
        <span className="gateway-ui-quiet">
          {workedOutText(vendor, now, when)}
        </span>
        {button}
      </div>
      {said}
      {vendor.mode === "off" ? (
        <p className="gateway-ui-quiet gateway-ui-balance-note">
          Not worked out: its mode is off.
          {isOn &&
            " It is still switched on, and the proxy keeps spreading conversations by weight until you stop it here."}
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

/** A lab whose shares the proxy can use. */
const SharedVendor = ({
  controls,
  explain,
  lab,
  ...props
}: VendorProps & {
  readonly controls: SharesControls;
  readonly explain: BalanceExplain;
  readonly lab: SharedLab;
}) => {
  const shares = useSharesSwitch({
    controls,
    explain,
    lab,
    vendor: props.vendor,
  });
  return <Vendor {...props} {...shares} />;
};

/** Shares in use of a lab that has none to show, as when its last account went. */
const Unlisted = ({
  controls,
  explain,
  lab,
}: {
  controls: SharesControls;
  explain: BalanceExplain;
  lab: SharedLab;
}) => {
  const { button, said } = useSharesSwitch({
    controls,
    explain,
    lab,
    vendor: undefined,
  });
  const name = labName(lab);
  return (
    <Card className="gateway-ui-balance">
      <div className="gateway-ui-balance-head">
        <div className="gateway-ui-lab">
          <LabTile lab={lab} name={name} size="small" />
          <span className="gateway-ui-lab-name">{name}</span>
        </div>
        <ToneChip tone="ok">In use</ToneChip>
        <span className="gateway-ui-quiet">No shares worked out</span>
        {button}
      </div>
      {said}
    </Card>
  );
};

/** What the gateway left alone in the proxy, and a putting back that is not finished. */
const Applying = ({ explain: { applying } }: { explain: BalanceExplain }) => (
  <>
    {applying?.unfinished === true && (
      <p>
        The proxy does not have everything back yet. The gateway goes on with it
        by itself.
      </p>
    )}
    {applying?.notes.map((note) => (
      <p className="gateway-ui-quiet" key={note}>
        {note}
      </p>
    ))}
  </>
);

const SUBTITLE = "Proposed shares and current proxy weights";

export const BalanceSection = ({
  explain,
  accounts,
  accountsOld,
  announce,
  error,
  locked,
  now,
  when,
}: {
  explain: BalanceExplain | null;
  accounts: readonly Account[];
  /** The accounts are from an earlier visit: the weights are the ones read with the shares. */
  accountsOld: boolean;
  announce: Announce;
  error: string | null;
  /** The shares are not what this visit read last, so nothing may act on them. */
  locked: boolean;
  now: number;
  when: When;
}) => {
  const { confirm, dialog } = useConfirm();
  const controls = { announce, confirm, locked };
  const listed = new Set(explain?.vendors.map(({ kind }) => kind));
  return (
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
      {explain !== null && <Applying explain={explain} />}
      {explain?.vendors
        .toSorted((a, b) => byLab(a.kind, b.kind))
        .map((vendor) => {
          const shown = { accounts, accountsOld, now, vendor, when };
          return isSharedLab(vendor.kind) ? (
            <SharedVendor
              {...shown}
              controls={controls}
              explain={explain}
              key={vendor.kind}
              lab={vendor.kind}
            />
          ) : (
            <Vendor {...shown} key={vendor.kind} />
          );
        })}
      {explain !== null &&
        labsSwitchedOn(explain)
          .filter((lab) => !listed.has(lab))
          .map((lab) => (
            <Unlisted
              controls={controls}
              explain={explain}
              key={lab}
              lab={lab}
            />
          ))}
      {dialog}
    </section>
  );
};
