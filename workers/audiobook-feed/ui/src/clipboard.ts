// Puts an address on the clipboard that is still being made when the button is pressed. Browsers
// take a copy only from a click: Safari lets go of it while the engine is asked, so the clipboard is
// handed the address to come at once, inside the click, where the browser can take one.
import { copyText } from "console-blocks/copy-button";

/** Whether the browser took what `made` resolves to; undefined there means nothing was made. */
const writeWhenMade = async (made: Promise<string | undefined>) => {
  // Typed as always there, and undefined on a page the browser does not call secure.
  const clipboard: Clipboard | undefined = navigator.clipboard;
  if (clipboard === undefined || typeof ClipboardItem === "undefined") {
    return false;
  }
  const text = async () => {
    const address = await made;
    if (address === undefined) {
      throw new Error("no address was made, so there is nothing to copy");
    }
    return new Blob([address], { type: "text/plain" });
  };
  const coming = text();
  // A browser that refuses the copy at once never looks at it, and nothing else would.
  void Promise.allSettled([coming]);
  try {
    await clipboard.write([new ClipboardItem({ "text/plain": coming })]);
    return true;
  } catch {
    return false;
  }
};

/** Called in a click on `beside`: the address, once made, and whether it is on the clipboard. */
export const copyWhenMade = async (
  made: Promise<string | undefined>,
  beside: HTMLElement
): Promise<
  { readonly address: string; readonly copied: boolean } | undefined
> => {
  const written = await writeWhenMade(made);
  const address = await made;
  return address === undefined
    ? undefined
    : { address, copied: written || (await copyText(address, beside)) };
};
