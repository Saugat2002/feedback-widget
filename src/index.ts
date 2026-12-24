/** The widget for any site: `import "@saugat2002/feedback-widget"` defines `<feedback-widget>`. */

import type { SubmitFeedback } from "./transport";
import { FeedbackWidgetElement } from "./widget";

export { FeedbackWidgetElement };
export type { FeedbackFields, FeedbackSentDetail } from "./widget";
export type { SubmitFeedback } from "./transport";

export type WidgetOptions = {
  /** Where the feedback is POSTed: your server route using `@saugat2002/feedback-widget/server`.
   * Default "/api/feedback". */
  endpoint?: string;
  /** The button's text. Default "Feedback". */
  label?: string;
  /** The form's heading. Default "Send feedback". */
  title?: string;
  position?: "bottom-right" | "bottom-left";
  /** Show an optional email field. */
  askEmail?: boolean;
  /** Show an optional name field. */
  askName?: boolean;
  /** The "What is it about?" chips. Default ["Bug", "Idea", "Question"]; false hides them. */
  types?: string[] | false;
  /** More parts of the page to blur in screenshots (CSS selectors), on top of
   * `[data-feedback-private]` and password fields. */
  privateSelector?: string;
  /** Sent with each feedback (`extra`, as JSON): user id, app version, … */
  extra?: Record<string, unknown>;
  /** Added to the POST, e.g. an auth header, or `X-Requested-With` for a backend that
   * wants it (Django apps often do). */
  headers?: Record<string, string>;
  /** "include" sends cookies to a backend on another domain. Default "same-origin". */
  credentials?: RequestCredentials;
  /** Send the form your own way (e.g. your API client, with its sign-in refresh) instead of
   * the POST to `endpoint`. Resolve when sent; throw to show an error. */
  onSubmit?: SubmitFeedback;
};

/** Defines `<feedback-widget>` (once). Done on import; call it again after a reset. */
export function register(tag = "feedback-widget") {
  if (typeof customElements !== "undefined" && !customElements.get(tag)) {
    customElements.define(tag, class extends FeedbackWidgetElement {});
  }
}

/** Adds the widget to the page (or `parent`) and returns it. */
export function mount(options: WidgetOptions = {}, parent: HTMLElement = document.body) {
  register();
  const el = document.createElement("feedback-widget");
  if (options.endpoint) el.setAttribute("endpoint", options.endpoint);
  if (options.label) el.setAttribute("label", options.label);
  if (options.title) el.setAttribute("title-text", options.title);
  if (options.position) el.setAttribute("position", options.position);
  if (options.askEmail) el.setAttribute("ask-email", "");
  if (options.askName) el.setAttribute("ask-name", "");
  if (options.types !== undefined) el.setAttribute("types", options.types ? options.types.join(",") : "");
  if (options.privateSelector) el.setAttribute("private-selector", options.privateSelector);
  if (options.credentials) el.setAttribute("credentials", options.credentials);
  if (options.extra) el.extra = options.extra;
  if (options.headers) el.headers = options.headers;
  if (options.onSubmit) el.onSubmit = options.onSubmit;
  parent.appendChild(el);
  return el;
}

register();
