// A dialog in the middle of the page, and along the bottom edge on a phone: Base UI's Dialog in the
// look of shadcn's. It is written here because adding shadcn's own to the generated files rewrites
// others of them.
import { Dialog as Primitive } from "@base-ui/react/dialog";
import { Button } from "console-blocks/ui/button";
import { XIcon } from "lucide-react";
import { useRef } from "react";
import type { ReactNode } from "react";

export const Dialog = ({
  children,
  description,
  finalFocus,
  footer,
  logo,
  onClose,
  open,
  title,
}: {
  readonly children?: ReactNode;
  readonly description?: ReactNode;
  /** Where focus goes once it closed; back to what opened it unless given, or when this is true. */
  readonly finalFocus?: () => HTMLElement | true | null;
  readonly footer?: ReactNode;
  readonly logo?: ReactNode;
  readonly onClose: () => void;
  readonly open: boolean;
  readonly title: ReactNode;
}) => {
  const close = useRef<HTMLButtonElement>(null);
  return (
    <Primitive.Root
      onOpenChange={(shown) => {
        if (!shown) {
          onClose();
        }
      }}
      open={open}
    >
      <Primitive.Portal>
        <Primitive.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Primitive.Popup
          finalFocus={finalFocus}
          // On Close, also where the description has something to press: one more Enter from what
          // opened the dialog would press that.
          initialFocus={close}
          className="bg-popover text-popover-foreground ring-foreground/10 fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col rounded-t-xl text-sm wrap-anywhere shadow-lg ring-1 transition duration-150 outline-none data-ending-style:opacity-0 data-starting-style:opacity-0 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        >
          <div className="flex items-start gap-3 p-4 pb-0">
            {logo}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 pr-8">
              <Primitive.Title className="text-foreground text-base font-medium">
                {title}
              </Primitive.Title>
              {description !== undefined && (
                <Primitive.Description
                  className="text-muted-foreground text-sm text-pretty"
                  render={<div />}
                >
                  {description}
                </Primitive.Description>
              )}
            </div>
          </div>
          <Primitive.Close
            ref={close}
            render={
              <Button
                aria-label="Close"
                className="absolute top-3 right-3"
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <XIcon aria-hidden />
          </Primitive.Close>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {children}
          </div>
          {Boolean(footer) && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t p-3">
              {footer}
            </div>
          )}
        </Primitive.Popup>
      </Primitive.Portal>
    </Primitive.Root>
  );
};
