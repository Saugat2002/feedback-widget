/** The one-file build for a <script> tag. It adds the widget itself when the tag has
 * `data-endpoint` (and optional data-label, data-title, data-position, data-ask-email),
 * and sets `window.FeedbackWidget` for `FeedbackWidget.mount({...})`. */

import { mount, register } from "./index";

export { mount, register };

const script = document.currentScript as HTMLScriptElement | null;
const data = script?.dataset;
if (data?.endpoint) {
  const start = () =>
    mount({
      endpoint: data.endpoint!,
      label: data.label,
      title: data.title,
      position: data.position === "bottom-left" ? "bottom-left" : undefined,
      askEmail: "askEmail" in data,
    });
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
