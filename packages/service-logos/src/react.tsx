// A service's bundled mark, else the supplied PNG, else a plain plug: never its initials.
// Nothing but attributes: no stylesheet, so it fits a page in iii's console and a page outside it
// alike. Sizes under 16 are refused by iii's console lint for icons.
import { useState } from "react";
import type { ReactElement } from "react";

import { logoOf } from "./index.ts";
import { Mark } from "./mark.tsx";
import { PLUG } from "./plug.ts";

/**
 * What `ServiceLogo` takes: the service's id, the size in pixels (24 when left out), and
 * `decorative` when the service's name is written beside it, so a screen reader says it once.
 */
export interface ServiceLogoProps {
  readonly service: string;
  /** The name it registered under, which titles an id not known here. */
  readonly name?: string;
  /** An engine-supplied PNG data URL, used only when there is no bundled mark. */
  readonly src?: string;
  readonly size?: number;
  readonly decorative?: boolean;
}

const MAX_PNG_URL = 128 * 1024;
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
        ref={(image) => {
          // An error before hydration has no listener to catch it.
          if (image?.complete === true && image.naturalWidth === 0) {
            setFailed(true);
          }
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
  if (logo.kind === "icon") {
    return <Mark decorative={decorative} logo={logo} size={size} />;
  }
  const plug = (
    <Mark
      decorative={decorative}
      logo={{ ...PLUG, title: logo.title }}
      size={size}
    />
  );
  if (src === undefined || src.length > MAX_PNG_URL || !PNG.test(src)) {
    return plug;
  }
  // A different source gets a fresh attempt, even if the previous PNG failed.
  return (
    <ImageTile
      key={src}
      label={decorative ? undefined : logo.title}
      size={size}
      src={src}
    >
      {plug}
    </ImageTile>
  );
};
