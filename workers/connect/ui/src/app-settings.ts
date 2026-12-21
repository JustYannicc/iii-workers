import { useAtomRefresh, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useEffect, useRef } from "react";

import {
  STOCK_READ_TIMEOUT_MS,
  STOCK_STATUS_TTL_MS,
} from "../../src/contracts.ts";
import type { Installation } from "./page-lists.ts";
import { checkInstalledVault, installations, installed } from "./state.ts";

const TYPE_SAFE = "judge-typesafe";

const configurationPath = (id: string) =>
  ["#/configuration/workers", encodeURIComponent(id)].join("/");

// The sidebar opens the form itself. Search and direct links can also name a field.
const visits = (hash: string, form: string | undefined) =>
  form !== undefined && (hash === form || hash.startsWith(`${form}/`));

export const settingsOf = ({ needs, settings, worker }: Installation) => {
  if (
    settings === undefined &&
    (worker === TYPE_SAFE ||
      !needs.some(
        (need) =>
          need !== "sign_in_by_hand" &&
          need !== "account" &&
          "setting" in need.key
      ))
  ) {
    return;
  }
  const field = settings?.field;
  const destination = [configurationPath(settings?.configuration_id ?? worker)];
  if (field !== undefined) {
    destination.push(encodeURIComponent(field));
  }
  return destination.join("/");
};

// Allow the stock form's 300 ms for reload, then a read from another tab can
// still finish with the previous key and cache that answer for its full lifetime.
const RECHECK_AFTER_RETURN_MS =
  300 + STOCK_READ_TIMEOUT_MS + STOCK_STATUS_TTL_MS;

export const useInstallations = () => {
  const listing = useAtomValue(installations);
  const checkVault = useAtomSet(checkInstalledVault);
  const refresh = useAtomRefresh(installed);
  // Rediscovering forms during the immediate refresh must not cancel the pending check.
  const target = useRef<string | undefined>(undefined);
  useEffect(() => {
    const provider = listing.apps.find((app) => app.worker === TYPE_SAFE);
    const id = provider?.settings?.configuration_id;
    target.current = id === undefined ? undefined : configurationPath(id);
  }, [listing.apps]);

  useEffect(() => {
    let visited = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const navigate = (event: HashChangeEvent) => {
      const from = new URL(event.oldURL).hash;
      const to = new URL(event.newURL).hash;
      if (visits(to, target.current)) {
        clearTimeout(timer);
        visited = true;
      }
      if (
        from.startsWith("#/configuration") &&
        !to.startsWith("#/configuration")
      ) {
        // Refresh the listing immediately. Only Check now requests a fresh vault check.
        checkVault("settings");
        if (visited || visits(from, target.current)) {
          clearTimeout(timer);
          visited = false;
          timer = setTimeout(refresh, RECHECK_AFTER_RETURN_MS);
        }
      }
    };
    window.addEventListener("hashchange", navigate);
    return () => {
      window.removeEventListener("hashchange", navigate);
      clearTimeout(timer);
    };
  }, [checkVault, refresh]);

  return listing;
};
