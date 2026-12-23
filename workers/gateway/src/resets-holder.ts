// Whose account a reset would be used on, in the words of the question. Two sign-ins can share an
// address (two ChatGPT workspaces, two Claude organizations), so the address is never all of it.
import { emailOf, labelOf } from "./accounts.ts";
import { present, withoutEmails } from "./fields.ts";
import type { Reading, ResetFile } from "./resets-ask.ts";
import type { ResetHolder } from "./resets-contract.ts";
import type { Instance } from "./settings.ts";

export const holderOf = (
  instance: Instance,
  file: ResetFile,
  { organizationName }: Pick<Reading, "organizationName">,
  withEmail: boolean
): ResetHolder => ({
  label: labelOf(instance, file),
  ...present({
    email: withEmail ? emailOf(file) : undefined,
    // Claude names a person's own organization after their address.
    organization:
      withEmail || organizationName === undefined
        ? organizationName
        : withoutEmails(organizationName),
    plan: file.id_token?.plan_type ?? file.rate_limit_tier,
  }),
});
