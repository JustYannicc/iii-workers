// Every resource's functions, served together.
import { Layer } from "effect";

import { aliases } from "./aliases.ts";
import { buildings } from "./buildings.ts";
import { calendarResources } from "./calendar-resources.ts";
import { chromeosCommands } from "./chromeos-commands.ts";
import { chromeos } from "./chromeos.ts";
import { customer } from "./customer.ts";
import { domains } from "./domains.ts";
import { features } from "./features.ts";
import { groups } from "./groups.ts";
import { members } from "./members.ts";
import { mobile } from "./mobile.ts";
import { orgUnits } from "./org-units.ts";
import { photos } from "./photos.ts";
import { planned } from "./planned.ts";
import { printServers } from "./print-servers.ts";
import { printerModels } from "./printer-models.ts";
import { printing } from "./printers.ts";
import { reports } from "./reports.ts";
import { roleAssignments } from "./role-assignments.ts";
import { roles } from "./roles.ts";
import { schemas } from "./schemas.ts";
import { security } from "./security.ts";
import { transfers } from "./transfers.ts";
import { users } from "./users.ts";

export const served = Layer.mergeAll(
  users,
  aliases,
  photos,
  groups,
  members,
  orgUnits,
  domains,
  roles,
  roleAssignments,
  schemas,
  security,
  customer,
  chromeos,
  chromeosCommands,
  mobile,
  printing,
  printerModels,
  printServers,
  buildings,
  calendarResources,
  features,
  reports,
  transfers,
  planned
);
