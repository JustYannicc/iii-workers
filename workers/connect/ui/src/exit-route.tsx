import { Button } from "console-blocks/ui/button";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

import type { Panels } from "./sign-in-tab.ts";
import type { ExitRoute } from "./web-readiness.ts";

// ADE can open the other pane beside this one without hiding the document. Check again
// on the first return to this column, or when Settings closes on an older console.
export const usePanelReturn = (
  root: RefObject<HTMLElement | null>,
  refresh: () => void
) => {
  const away = useRef(false);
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

/** Opens the route a website goes out through, at the app that keeps it. */
export const OpenExitApp = ({
  exit: { app, route },
  panels,
  leaving,
}: {
  exit: ExitRoute;
  panels: Panels | undefined;
  leaving: () => void;
}) => {
  const opens = `Open ${app.name}`;
  if (panels === undefined) {
    return (
      <Button
        nativeButton={false}
        render={
          <a aria-label={`${opens} settings`} href={app.settings(route)} />
        }
        onClick={leaving}
        size="sm"
        variant="outline"
      >
        {opens} settings
      </Button>
    );
  }
  return (
    <Button
      onClick={() => {
        leaving();
        panels.open({
          context: { route, section: app.page.section },
          pageId: app.page.id,
        });
      }}
      size="sm"
      variant="outline"
    >
      {opens}
    </Button>
  );
};
