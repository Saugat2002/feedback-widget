/** React: `<FeedbackWidget />` (posts to /api/feedback; set `endpoint` to change it). A client component; the element
 * is defined in the browser only, so it is safe in server-rendered apps (Next.js). */

import { useEffect, useRef } from "react";

import type { FeedbackSentDetail, FeedbackWidgetElement, WidgetOptions } from "./index.js";

export type FeedbackWidgetProps = WidgetOptions & {
  onSent?: (detail: FeedbackSentDetail) => void;
  onError?: (error: unknown) => void;
};

export function FeedbackWidget({
  endpoint,
  label,
  title,
  position,
  askEmail,
  askName,
  types,
  privateSelector,
  extra,
  headers,
  credentials,
  onSubmit,
  onSent,
  onError,
}: FeedbackWidgetProps) {
  const ref = useRef<FeedbackWidgetElement>(null);

  useEffect(() => {
    void import("./index.js"); // defines <feedback-widget> in the browser
  }, []);

  useEffect(() => {
    // Set once the element is defined: before that, its defaults would overwrite them.
    let live = true;
    void customElements.whenDefined("feedback-widget").then(() => {
      const el = ref.current;
      if (!live || !el) return;
      el.extra = extra ?? null;
      el.headers = headers ?? {};
      el.onSubmit = onSubmit ?? null;
    });
    return () => {
      live = false;
    };
  }, [extra, headers, onSubmit]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sent = (e: Event) => onSent?.((e as CustomEvent<FeedbackSentDetail>).detail);
    const failed = (e: Event) => onError?.((e as CustomEvent).detail);
    el.addEventListener("feedback-sent", sent);
    el.addEventListener("feedback-error", failed);
    return () => {
      el.removeEventListener("feedback-sent", sent);
      el.removeEventListener("feedback-error", failed);
    };
  }, [onSent, onError]);

  return (
    <feedback-widget
      ref={ref}
      endpoint={endpoint}
      label={label}
      title-text={title}
      position={position}
      ask-email={askEmail ? "" : undefined}
      ask-name={askName ? "" : undefined}
      types={types === undefined ? undefined : types ? types.join(",") : ""}
      private-selector={privateSelector}
      credentials={credentials}
    />
  );
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "feedback-widget": React.DetailedHTMLProps<
        React.HTMLAttributes<FeedbackWidgetElement>,
        FeedbackWidgetElement
      > & {
        endpoint?: string;
        label?: string;
        "title-text"?: string;
        position?: string;
        "ask-email"?: string;
        "ask-name"?: string;
        types?: string;
        "private-selector"?: string;
        credentials?: string;
      };
    }
  }
}
