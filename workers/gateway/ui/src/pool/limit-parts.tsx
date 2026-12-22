import { useId, useState } from "react";
import type { ReactNode } from "react";

import { providerName } from "../format.ts";
import { weeklyPosition } from "../verdict.ts";
import { LabMark } from "./lab.tsx";

export const amount = (percent: number) => {
  if (percent > 0 && percent < 1) {
    return "<1%";
  }
  return percent > 99 && percent < 100 ? ">99%" : `${Math.round(percent)}%`;
};

export const tone = (percent: number, reserve: number) => {
  if (percent === 0) {
    return "empty";
  }
  return weeklyPosition(percent / 100, reserve) === "above"
    ? "good"
    : "reserve";
};

export const LimitButton = ({
  children,
  detail,
}: {
  children: ReactNode;
  detail: ReactNode;
}) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="pool-live-row">
      <button
        type="button"
        aria-describedby={id}
        aria-expanded={open}
        onMouseEnter={() => {
          setOpen(true);
        }}
        onMouseLeave={() => {
          setOpen(false);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
          }
        }}
      >
        {children}
      </button>
      <span role="tooltip" id={id} hidden={!open} className="pool-live-detail">
        {detail}
      </span>
    </div>
  );
};

export const LimitSection = ({
  children,
  caption,
}: {
  children: ReactNode;
  caption?: string | undefined;
}) => (
  <section aria-label="Left right now" className="gateway-ui-section pool-live">
    <div className="gateway-ui-section-head">
      <h2>Left right now</h2>
      {caption !== undefined && <span className="pool-caption">{caption}</span>}
    </div>
    <ul className="pool-live-groups">{children}</ul>
  </section>
);

export const ProviderLimits = ({
  provider,
  age = null,
  children,
}: {
  provider: string;
  age?: string | null;
  children: ReactNode;
}) => (
  <li>
    <h3 className="pool-lab-title">
      <LabMark
        provider={provider}
        identity={{ name: providerName(provider) }}
        size="small"
      />
      {providerName(provider)}
      {age !== null && <span className="pool-caption">{age}</span>}
    </h3>
    {children}
  </li>
);
