import { registrationWords } from "./failure-words.ts";
import type { Tab } from "./look.ts";
import type { Snapshot } from "./suites.ts";

type Rows = NonNullable<Snapshot["refused_registrations"]>;

export const refusedUnder = (rows: Rows, tab: Tab): Rows =>
  tab === "all" || tab === "attention" ? rows : [];

export const RefusedRegistration = ({ row }: { row: Rows[number] }) => (
  <li className="py-3 text-sm wrap-anywhere">
    {row.worker} tried to add {row.service ?? "a service"} and Connect
    couldn&apos;t accept it: {registrationWords(row.said_id, row.said)}
  </li>
);
