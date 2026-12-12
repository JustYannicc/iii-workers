import { useState } from "react";

import { labLogos } from "../lab-logos.ts";
import type { LabIdentity } from "./lab-name.ts";

// A lab's series colour in charts and bars. State (out, flagged, failing) always uses the
// destructive and warning tokens with an icon and words, so a lab hue never has to say anything on
// its own. Provider icons keep their own colours; a missing icon uses the label badge.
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

/**
 * A lab's logo tile, the same in every overview section: the provider app's own icon when the pool
 * view supplies one, else the product logo the overview mock uses, else the lab name's initial.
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
  const logo = labLogos[provider];
  const [broken, setBroken] = useState<readonly string[]>([]);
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
  if (logo !== undefined && !broken.includes(logo)) {
    return (
      <span
        aria-hidden="true"
        data-lab-mark="logo"
        // The mock's white tile in both schemes: these logos are drawn for a light ground.
        className={`pool-lab-logo ${tile}`}
      >
        <img
          src={logo}
          alt=""
          draggable={false}
          className="pool-lab-image"
          onError={() => {
            setBroken((previous) => [...previous, logo]);
          }}
        />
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
