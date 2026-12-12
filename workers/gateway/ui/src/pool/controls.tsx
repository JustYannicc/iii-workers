import { ShadcnButton } from "@iii-dev/console-ui";
import type { ShadcnButtonProps } from "@iii-dev/console-ui";

type ButtonProps = Omit<ShadcnButtonProps, "className"> & {
  className?: string;
};

export const Button = function Button({
  className,
  variant,
  ...props
}: ButtonProps) {
  return (
    <ShadcnButton
      className={`pool-button ${className ?? ""}`}
      data-pool-link={variant === "link" || undefined}
      {...(variant === undefined ? {} : { variant })}
      {...props}
    />
  );
};
