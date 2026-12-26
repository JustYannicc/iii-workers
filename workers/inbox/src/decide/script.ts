// The pages' one script: it asks the device for the passkey when a button says so, and sends the
// form with what the device signed. Without it a page still shows and denies. It writes only text.
import { createHash } from "node:crypto";

export const SCRIPT = `
for (const at of document.querySelectorAll("time")) {
  at.textContent = new Date(at.dateTime).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}
for (const form of document.forms) {
  const link = form.elements.namedItem("link");
  if (link && location.hash.length > 1) {
    link.value = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
  }
  const say = (text) => {
    const line = form.querySelector("[role=status]") ?? form.appendChild(document.createElement("p"));
    line.setAttribute("role", "status");
    line.textContent = text;
  };
  const add = (name, value) => {
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.append(field);
  };
  form.addEventListener("submit", async (event) => {
    const button = event.submitter;
    const asked = button?.dataset.passkey;
    if (!asked) return;
    event.preventDefault();
    const kind = window.PublicKeyCredential;
    if (!kind?.parseRequestOptionsFromJSON || !kind.parseCreationOptionsFromJSON) {
      say("This browser is too old for this. Update it, then try again.");
      return;
    }
    button.disabled = true;
    try {
      const { create, get } = JSON.parse(asked);
      const made = create
        ? await navigator.credentials.create({ publicKey: kind.parseCreationOptionsFromJSON(create) })
        : await navigator.credentials.get({ publicKey: kind.parseRequestOptionsFromJSON(get) });
      add("proof", JSON.stringify(made.toJSON()));
      add(button.name, button.value);
      form.submit();
    } catch (error) {
      button.disabled = false;
      say(error?.name === "InvalidStateError"
        ? "This device can already use a passkey that decides here, so it needs no other. Open Inbox's page and sign in."
        : "Not confirmed, so nothing was sent. Tap again to try once more.");
    }
  });
}
`;

/** What lets this script run, and no other. */
export const SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;
