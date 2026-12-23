// A service's bundled mark, else the supplied PNG, else a plain plug: never its initials.
// Nothing but attributes: no stylesheet, so it fits a page in iii's console and a page outside it
// alike. Sizes under 16 are refused by iii's console lint for icons.
import { useCallback, useState } from "react";
import type { ReactElement } from "react";

import type { Icon } from "./drawing.ts";
import { ICONS } from "./icons.ts";
import { logoOf, takesTextColour, vanishes } from "./index.ts";
import { Paint } from "./paint.tsx";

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

// Match console-blocks' dark variant even when the console theme differs
// from the OS. Observe only the ancestors of a mark that has two variants.
const Mark = ({
  logo,
  decorative,
  size,
}: {
  readonly logo: Icon;
  readonly decorative: boolean;
  readonly size: number;
}) => {
  const [isDark, setDark] = useState(false);
  const watch = useCallback((svg: SVGSVGElement | null) => {
    if (svg === null) {
      return;
    }
    const sync = () => {
      setDark(svg.closest('.dark, [data-theme="dark"]') !== null);
    };
    sync();
    const observer = new MutationObserver(sync);
    for (
      let node = svg.parentElement;
      node !== null;
      node = node.parentElement
    ) {
      observer.observe(node, { attributeFilter: ["class", "data-theme"] });
    }
    return () => {
      observer.disconnect();
    };
  }, []);
  const alternate = vanishes(logo.hex, "dark") ? logo.dark : undefined;
  const drawing = isDark && alternate ? alternate : logo;
  const inks = [drawing, ...(drawing.layers ?? [])];
  // Keep a light detail on a coloured field (YouTube's play triangle).
  // Use text colour if the mark as a whole would disappear.
  const tint = !logo.dark && takesTextColour(inks.map(({ hex }) => hex));
  return (
    <svg
      aria-hidden={decorative || undefined}
      height={size}
      overflow={drawing.overflow ?? "visible"}
      preserveAspectRatio="xMidYMid meet"
      ref={alternate ? watch : undefined}
      role={decorative ? undefined : "img"}
      viewBox={drawing.viewBox ?? "0 0 24 24"}
      width={size}
    >
      {decorative ? null : <title>{logo.title}</title>}
      <Paint drawing={drawing} tint={tint} />
    </svg>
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
      logo={{ ...ICONS["own-service"], title: logo.title }}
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
