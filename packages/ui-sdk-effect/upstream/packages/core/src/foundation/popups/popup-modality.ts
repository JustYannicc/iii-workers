// The preset feature that writes `data-modality` on a popup's content while
// it shows, so a popup whose preset leaves it out never bundles the tracker.
import { modalityOf, trackModality } from "../kernel/modality"
import type { PopupCore } from "./create-popup"

function popupModality(core: PopupCore) {
  return (el: HTMLElement) =>
    trackModality(el, modalityOf(core.popup.opener()), () =>
      core.rules?.modalityKeys
        ? core.rules.modalityKeys()
        : [core.triggerElement()]
    )
}

export { popupModality }
