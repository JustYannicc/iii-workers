import type { ConfirmOptions, InputProps } from "@iii-dev/console-ui";
import { createElement, useState } from "react";

// Controls supplied by the console import map in a real tab.
export {
  Badge,
  SegmentedControl,
  ShadcnButton,
  uiClasses,
} from "../../ui/fixtures/usage-host.tsx";
export const PageShell = "section";
export const PageHeader = () => null;
export const PageMain = "main";
export const Input = ({ onChange, ...props }: InputProps) =>
  createElement("input", {
    ...props,
    onChange: (event) => {
      onChange(event.currentTarget.value);
    },
  });
export const Card = "section";
export const Button = "button";
export const StatusDot = "span";
export const LiveRegion = () => null;
export const Skeleton = "div";
/** The console's one confirmation: its words and its two buttons, without its look. */
export const useConfirm = () => {
  const [open, setOpen] = useState<
    ConfirmOptions & { readonly settle: (sure: boolean) => void }
  >();
  const button = (sure: boolean, label: string) =>
    createElement(
      "button",
      {
        onClick: () => {
          open?.settle(sure);
          setOpen(undefined);
        },
        type: "button",
      },
      label
    );
  return {
    confirm: async (question: ConfirmOptions) => {
      const answer = Promise.withResolvers<boolean>();
      setOpen({ ...question, settle: answer.resolve });
      return await answer.promise;
    },
    dialog:
      open === undefined
        ? null
        : createElement(
            "div",
            { "aria-label": open.title, role: "alertdialog" },
            createElement("p", null, open.description),
            button(false, "Cancel"),
            button(true, open.confirmLabel ?? "Continue")
          ),
  };
};
