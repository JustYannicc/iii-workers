import { Button } from "console-blocks/ui/button";
import { useAtomRefresh } from "iii-effect-ui/react";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

import type { Panels } from "./sign-in-tab.ts";
import { webReadiness } from "./state.ts";
import type { ExitRoute } from "./web-readiness.ts";

// ADE can open the other pane beside this one without hiding the document. Check again
// on the first return to this column, or when Settings closes on an older console.
export const useRouteReturn = (root: RefObject<HTMLElement | null>) => {
  const away = useRef(false);
  const refresh = useAtomRefresh(webReadiness);
  useEffect(() => {
    const column = root.current?.closest("[data-page-scroll]");
    const returned = () => {
      if (away.current && !window.location.hash.startsWith("#/configuration")) {
        away.current = false;
        refresh();
      }
    };
    column?.addEventListener("focusin", returned);
    column?.addEventListener("pointerenter", returned);
    window.addEventListener("hashchange", returned);
    return () => {
      column?.removeEventListener("focusin", returned);
      column?.removeEventListener("pointerenter", returned);
      window.removeEventListener("hashchange", returned);
    };
  }, [root, refresh]);
  return () => {
    away.current = true;
  };
};

export const OpenTailscale = ({
  exit,
  panels,
  leaving,
}: {
  exit: ExitRoute;
  panels: Panels | undefined;
  leaving: () => void;
}) => {
  const { configuration, route } = exit;
  if (panels === undefined) {
    const href = [
      "#/configuration/workers",
      encodeURIComponent(configuration),
      "egress/routes",
      encodeURIComponent(route),
      "exit_nodes",
    ].join("/");
    return (
      <Button
        nativeButton={false}
        render={<a href={href} aria-label="Open Tailscale settings" />}
        onClick={leaving}
        size="sm"
        variant="outline"
      >
        Open Tailscale settings
      </Button>
    );
  }
  return (
    <Button
      onClick={() => {
        leaving();
        panels.open({
          context: { route, section: "egress-routes" },
          pageId: "tailscale",
        });
      }}
      size="sm"
      variant="outline"
    >
      Open Tailscale
    </Button>
  );
};
