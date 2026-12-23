import { useAtomValue } from "iii-effect-ui/react";
import { ServiceLogo } from "service-logos/react";
import type { ServiceLogoProps } from "service-logos/react";

import { iconSources } from "./state.ts";

// The suite uses the service chosen for its sign-in, even if another worker sorts first.
export const ConnectionLogo = ({
  declared,
  member,
  service,
  ...props
}: Omit<ServiceLogoProps, "src"> & {
  declared?: string | undefined;
  member?: string | undefined;
}) => {
  const sources = useAtomValue(iconSources);
  const src = sources.get(member ?? service);
  return (
    <ServiceLogo
      {...props}
      service={declared ?? service}
      {...(src === undefined ? {} : { src })}
    />
  );
};

/** A service's logo in its row's square, its name written beside it. */
export const RowLogo = (
  props: Pick<
    Parameters<typeof ConnectionLogo>[0],
    "declared" | "member" | "service"
  >
) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
    <ConnectionLogo {...props} decorative size={24} />
  </span>
);
