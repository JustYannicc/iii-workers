// Small pieces the sections share: a meter, a status chip, a lab's logo tile and an
// inline error. Everything else comes from @iii-dev/console-ui.
import { Badge, StatusDot } from "@iii-dev/console-ui";
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Mark } from "service-logos/mark";

import type { Tone } from "./account-state.ts";
import { leftText, wholeLeft } from "./format.ts";
import { labLogos } from "./lab-logos.ts";
import { meterLevel } from "./limits.ts";

const BADGE = { muted: "default", ok: "ok", warn: "warn" } as const;
const DOT = { muted: "ghost", ok: "ok", warn: "warn" } as const;

/** A chip: a dot and a few words, tinted by state. */
export const ToneChip = ({
  tone,
  children,
}: {
  tone: Tone;
  children: ReactNode;
}) => (
  <Badge className="gateway-ui-chip" variant={BADGE[tone]}>
    <StatusDot aria-hidden="true" tone={DOT[tone]} />
    {children}
  </Badge>
);

/** A thin bar of what is left: green from 70%, amber from 30%, red below. */
export const Meter = ({ share, label }: { share: number; label: string }) => {
  const percent = wholeLeft(share * 100);
  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent}
      aria-valuetext={leftText(share * 100)}
      className="gateway-ui-meter"
      role="meter"
    >
      <span data-level={meterLevel(share)} style={{ width: `${percent}%` }} />
    </div>
  );
};

/** A lab's logo in its own colours, else its initial on the lab's ink. */
export const LabTile = ({
  lab,
  name,
  size = "large",
}: {
  lab: string;
  name: string;
  size?: "large" | "small";
}) => {
  const logo = labLogos.get(lab);
  if (logo === undefined) {
    return (
      <span
        aria-hidden="true"
        className="gateway-ui-tile"
        data-initial=""
        data-lab={lab}
        data-size={size}
      >
        {name.charAt(0).toUpperCase()}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="gateway-ui-tile"
      data-lab={lab}
      data-size={size}
    >
      <Mark decorative logo={logo} size={size === "small" ? 16 : 24} />
    </span>
  );
};

/** A failed call's message, beside the control that made it. */
export const InlineError = ({ message }: { message: string }) => (
  <p className="gateway-ui-error">
    <CircleAlert aria-hidden="true" size={16} />
    <span>{message}</span>
  </p>
);
