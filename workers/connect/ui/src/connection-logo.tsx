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
  const src =
    declared === undefined ? sources.get(member ?? service) : undefined;
  return (
    <ServiceLogo
      {...props}
      service={declared ?? service}
      {...(src === undefined ? {} : { src })}
    />
  );
};
