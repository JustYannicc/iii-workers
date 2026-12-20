// A single service already has its logo on the suite. For a shared sign-in, identify
// each enabled service and the service asking for each input beside its name.
import { ConnectionLogo } from "./connection-logo.tsx";
import { servicesOn } from "./look.ts";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";

export const AccountServices = ({
  row,
  suite,
}: {
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const on = servicesOn(suite, row);
  if (suite.services.length < 2 || on.length === 0) {
    return null;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {on.map((service) => (
        <span
          className="text-muted-foreground inline-flex items-center gap-1.5 text-sm"
          key={service.id}
        >
          <ConnectionLogo decorative service={service.id} size={16} />
          {service.name}
        </span>
      ))}
    </span>
  );
};

export const InputLabel = ({
  input,
  suite,
}: {
  input: InputRow;
  suite: SuiteRow;
}) => (
  <>
    {suite.services.length > 1 && (
      <ConnectionLogo decorative service={input.service} size={16} />
    )}
    <span className="min-w-0 text-sm font-medium">
      {input.label}
      {suite.services.length > 1 ? ` · ${input.serviceName}` : ""}
    </span>
  </>
);
