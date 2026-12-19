// A QR code drawn on the page from what it holds, dark on light whatever the theme, so a phone
// reads it: its modules painted on a canvas here, sent nowhere and kept nowhere. Connect sends
// only one small enough to scan in the box (MOST_QR_BYTES); one that still cannot be drawn is
// said in words, never taken down with the page.
import { useLayoutEffect, useMemo, useRef } from "react";
import { encode } from "uqr";

import { QUIET } from "./look.ts";

/** A QR code's modules, its quiet border included: true is dark; none when it cannot be drawn. */
export const qrModules = (
  data: string
): readonly (readonly boolean[])[] | undefined => {
  try {
    return encode(data, { border: 2, ecc: "M" }).data;
  } catch {
    return undefined;
  }
};

/** How many canvas pixels one module takes, so the code stays sharp on a dense screen. */
const PIXELS_PER_MODULE = 8;

export const QrCode = ({ data, label }: { data: string; label: string }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const modules = useMemo(() => qrModules(data), [data]);
  const drawable = modules !== undefined;
  useLayoutEffect(() => {
    const drawn = canvas.current;
    const paint = drawn?.getContext("2d");
    if (
      drawn === null ||
      paint === null ||
      paint === undefined ||
      modules === undefined
    ) {
      return;
    }
    const size = modules.length * PIXELS_PER_MODULE;
    drawn.width = size;
    drawn.height = size;
    paint.fillStyle = "white";
    paint.fillRect(0, 0, size, size);
    paint.fillStyle = "black";
    for (const [y, row] of modules.entries()) {
      for (const [x, dark] of row.entries()) {
        if (dark) {
          paint.fillRect(
            x * PIXELS_PER_MODULE,
            y * PIXELS_PER_MODULE,
            PIXELS_PER_MODULE,
            PIXELS_PER_MODULE
          );
        }
      }
    }
    return () => {
      // Gone with the step: nothing of the code stays painted.
      paint.clearRect(0, 0, drawn.width, drawn.height);
    };
  }, [modules]);
  return (
    <figure className="m-0 flex flex-col gap-2">
      <canvas
        aria-hidden
        className={drawable ? "size-56 shrink-0 rounded-md bg-white" : "hidden"}
        ref={canvas}
      />
      <figcaption className={drawable ? "sr-only" : QUIET}>
        {drawable
          ? label
          : "This QR code can't be shown here. Use the other way to sign in, or start again."}
      </figcaption>
    </figure>
  );
};
