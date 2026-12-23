/** The one-file build for a <script> tag. It adds the widget itself, posting to
 * `data-endpoint` (default /api/feedback), with optional data-label, data-title,
 * data-position, data-ask-email, data-ask-name, data-types, data-private-selector and
 * data-credentials. With `data-manual` it adds nothing: call
 * `FeedbackWidget.mount({...})` yourself. */

import { mount, register } from "./index";

export { mount, register };

const script = document.currentScript as HTMLScriptElement | null;
const data = script?.dataset;
if (data && !("manual" in data)) {
  const start = () =>
    mount({
      endpoint: data.endpoint,
      label: data.label,
      title: data.title,
      position: data.position === "bottom-left" ? "bottom-left" : undefined,
      askEmail: "askEmail" in data,
      askName: "askName" in data,
      types: data.types === undefined ? undefined : data.types ? data.types.split(",") : false,
      privateSelector: data.privateSelector,
      credentials: data.credentials as RequestCredentials | undefined,
    });
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
