import { useAtomValue } from "iii-effect-ui/react";
import { ServiceLogo } from "service-logos/react";
import type { ServiceLogoProps } from "service-logos/react";

import { iconSources } from "./state.ts";

// A suite may have no service of its own. Its first service supplies the fallback in that case.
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
    declared === undefined
      ? (sources.get(service) ?? sources.get(member ?? service))
      : undefined;
  return (
    <ServiceLogo
      {...props}
      service={declared ?? service}
      {...(src === undefined ? {} : { src })}
    />
  );
};
