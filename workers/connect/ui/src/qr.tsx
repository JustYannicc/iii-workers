// A QR code drawn on the page from what it holds, dark on light whatever the theme, so a phone
// reads it: its modules painted on a canvas here, sent nowhere and kept nowhere.
import { useLayoutEffect, useRef } from "react";
import { encode } from "uqr";

/** A QR code's modules, its quiet border included: true is dark. */
export const qrModules = (data: string): readonly (readonly boolean[])[] =>
  encode(data, { border: 2, ecc: "M" }).data;

/** How many canvas pixels one module takes, so the code stays sharp on a dense screen. */
const PIXELS_PER_MODULE = 8;

export const QrCode = ({ data, label }: { data: string; label: string }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const drawn = canvas.current;
    const paint = drawn?.getContext("2d");
    if (drawn === null || paint === null || paint === undefined) {
      return;
    }
    const modules = qrModules(data);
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
  }, [data]);
  return (
    <figure className="m-0 flex flex-col">
      <canvas
        aria-hidden
        className="size-48 shrink-0 rounded-md bg-white"
        ref={canvas}
      />
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
};
