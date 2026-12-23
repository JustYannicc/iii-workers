import { Mark } from "service-logos/mark";

import { labLogos } from "../lab-logos.ts";
import type { LabIdentity } from "./lab-name.ts";

// A lab's series colour in charts and bars. State (out, flagged, failing) always uses the
// destructive and warning tokens with an icon and words, so a lab hue never has to say anything on
// its own. Logos keep their own colours; a lab without one gets its initial.
const colors = new Map([
  ["codex", "var(--lab-codex)"],
  ["claude", "var(--lab-claude)"],
  ["kimi", "var(--lab-kimi)"],
  ["kimi-ai", "var(--lab-kimi)"],
  ["xai", "var(--lab-xai)"],
]);

export const labColor = (provider: string | null) =>
  (provider === null ? undefined : colors.get(provider)) ??
  "color-mix(in srgb, var(--pool-fg) 55%, transparent)";

// The approved mock's tiles: usage rows, By lab, Where it's heading, capacity.
export const labMarkSizes = {
  small: "pool-lab-small",
  medium: "pool-lab-medium",
  forecast: "pool-lab-forecast",
  large: "pool-lab-large",
};

const labMarkPixels = { small: 16, medium: 18, forecast: 20, large: 24 };

/**
 * A lab's logo, the same in every overview section, else the lab name's initial on a tile.
 * Until the pool view lists the lab, the tile stays blank, like its name.
 */
export const LabMark = function LabMark({
  provider,
  identity,
  size = "medium",
}: {
  provider: string;
  identity: LabIdentity | undefined;
  size?: keyof typeof labMarkSizes;
}) {
  const logo = labLogos.get(provider);
  const tile = `pool-lab-tile ${labMarkSizes[size]}`;
  if (identity === undefined) {
    return (
      <span
        aria-hidden="true"
        data-lab-mark="pending"
        className={`pool-lab-pending ${tile}`}
      />
    );
  }
  if (logo !== undefined) {
    return (
      <span
        aria-hidden="true"
        data-lab-mark="logo"
        className={`pool-lab-logo ${tile}`}
      >
        <Mark decorative logo={logo} size={labMarkPixels[size]} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-lab-mark="unavailable"
      // A borderless fill: an outlined square beside a label reads as a checkbox.
      className={`pool-lab-initial ${tile}`}
      style={{ background: labColor(provider) }}
    >
      {identity.name.slice(0, 1).toUpperCase()}
    </span>
  );
};
