// A service's bundled mark, supplied PNG or initials in a rounded square.
// Nothing but attributes: no stylesheet, so it fits a page in
// iii's console and a page outside it alike. Sizes under 16 are refused by iii's console lint for
// icons; 24 and up keep a one- or two-letter monogram at the console's 11px floor, and 32 a
// three-letter one (AWS, SBB).
import { useState } from "react";
import type { ReactElement } from "react";

import { charactersOf, logoOf, vanishes } from "./index.ts";

/** A monogram's font size in the 24-unit box, by its number of letters (one, two, three). */
const MONOGRAM_FONT = [13, 11, 8.5] as const;

/**
 * What `ServiceLogo` takes: the service's id, the size in pixels (24 when left out), and
 * `decorative` when the service's name is written beside it, so a screen reader says it once.
 */
export interface ServiceLogoProps {
  readonly service: string;
  /** The name it registered under: titles, and lends a monogram its letters, for an id not known here. */
  readonly name?: string;
  /** An engine-supplied PNG data URL, used only when there is no bundled mark. */
  readonly src?: string;
  readonly size?: number;
  readonly decorative?: boolean;
}

const PNG = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u;

const ImageTile = ({
  children,
  label,
  size,
  src,
}: {
  readonly children: ReactElement;
  readonly label: string | undefined;
  readonly size: number;
  readonly src: string;
}) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return children;
  }
  const named =
    label === undefined
      ? { "aria-hidden": true }
      : { "aria-label": label, role: "img" };
  return (
    <span {...named}>
      <img
        alt=""
        height={size}
        onError={() => {
          setFailed(true);
        }}
        src={src}
        width={size}
      />
    </span>
  );
};

export const ServiceLogo = ({
  decorative = false,
  name,
  service,
  size = 24,
  src,
}: ServiceLogoProps) => {
  const logo = logoOf(service, name);
  const named = decorative ? { "aria-hidden": true } : { role: "img" };
  const title = decorative ? null : <title>{logo.title}</title>;
  if (logo.kind === "icon") {
    return (
      <svg
        {...named}
        fill={vanishes(logo.hex) ? "currentColor" : `#${logo.hex}`}
        height={size}
        viewBox="0 0 24 24"
        width={size}
      >
        {title}
        <path d={logo.path} />
      </svg>
    );
  }
  const monogram = (
    <svg {...named} height={size} viewBox="0 0 24 24" width={size}>
      {title}
      <rect
        fill="none"
        height="22"
        rx="6"
        stroke="currentColor"
        strokeOpacity="0.35"
        width="22"
        x="1"
        y="1"
      />
      <text
        dominantBaseline="central"
        fill="currentColor"
        fontSize={
          MONOGRAM_FONT[Math.min(charactersOf(logo.letters).length, 3) - 1] ??
          11
        }
        fontWeight={600}
        textAnchor="middle"
        x="12"
        y="12.5"
      >
        {logo.letters}
      </text>
    </svg>
  );
  if (src === undefined || !PNG.test(src)) {
    return monogram;
  }
  // A different source gets a fresh attempt, even if the previous PNG failed.
  return (
    <ImageTile
      key={src}
      label={decorative ? undefined : logo.title}
      size={size}
      src={src}
    >
      {monogram}
    </ImageTile>
  );
};
