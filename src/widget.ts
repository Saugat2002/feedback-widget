/** `<feedback-widget endpoint="/api/feedback">`: a floating Feedback button. The user writes
 * a note, can add a screenshot of the page and snip and draw on it, and it is sent as a
 * multipart POST to `endpoint` (your server, which passes it on to Slack; see `./server`). */

import { editScreenshot } from "./editor";
import { STYLES } from "./styles";
import { failureText, sendFeedback, type SubmitFeedback } from "./transport";
import { privateRegions, type Rect } from "./geometry";
import { feedbackTypes } from "./options";

/** What the widget sends, as `multipart/form-data` fields. */
export type FeedbackFields = {
  message: string;
  email?: string;
  /** The page, without its query string or hash (they can hold private data). */
  page: string;
  title: string;
  userAgent: string;
  viewport: string;
  /** `extra` as JSON, when set. */
  extra?: string;
  /** PNG, when the user added one. */
  screenshot?: File;
};

export type FeedbackSentDetail = { message: string; screenshot: boolean };

// Lets the module load on a server (Next.js and others render pages there): the class is
// only defined, never used, without a DOM.
const Base = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class FeedbackWidgetElement extends Base {
  static observedAttributes = ["label", "position", "ask-email", "ask-name", "title-text", "types"];

  /** Sent with each feedback as JSON (`extra`): a user id, app version, plan, … */
  extra: Record<string, unknown> | null = null;
  /** Added to the POST, e.g. an auth header for your endpoint. */
  headers: Record<string, string> = {};
  /** Sends the form your own way instead of the POST to `endpoint` (which, with `headers`
   * and `credentials`, is then unused). Resolve when sent; throw to show an error. */
  onSubmit: SubmitFeedback | null = null;

  #root!: ShadowRoot;
  #shot: Blob | null = null;
  #shotUrl: string | null = null;
  #base: HTMLCanvasElement | null = null;
  #busy = false;

  connectedCallback() {
    if (!this.#root) {
      this.#root = this.attachShadow({ mode: "open" });
      this.#render();
    }
  }

  attributeChangedCallback() {
    if (this.#root) this.#render();
  }

  /** Default "/api/feedback", the route `npx @saugat2002/feedback-widget init` adds. */
  get endpoint() {
    return this.getAttribute("endpoint") || "/api/feedback";
  }

  // React 19 sets props that exist on the element as properties, so this needs a setter.
  set endpoint(value: string) {
    this.setAttribute("endpoint", value);
  }

  /** Cookies on the POST: "same-origin" (default), or "include" for a backend on another
   * domain that signs users in with cookies (it must allow this origin with credentials). */
  get credentials(): RequestCredentials {
    const v = this.getAttribute("credentials");
    return v === "include" || v === "omit" ? v : "same-origin";
  }

  set credentials(value: RequestCredentials) {
    this.setAttribute("credentials", value);
  }

  /** CSS selectors (comma-separated) for more parts of the page to blur in screenshots, on
   * top of `[data-feedback-private]` and password fields, which are always blurred. */
  get privateSelector(): string {
    return this.getAttribute("private-selector") ?? "";
  }

  set privateSelector(value: string) {
    this.setAttribute("private-selector", value);
  }

  /** Opens the form, as if the button was pressed. */
  open() {
    this.#panel()?.removeAttribute("hidden");
    this.#launcher()?.setAttribute("aria-expanded", "true");
    this.#root.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }

  close() {
    this.#panel()?.setAttribute("hidden", "");
    this.#launcher()?.setAttribute("aria-expanded", "false");
    this.#launcher()?.focus();
  }

  #panel = () => this.#root.querySelector<HTMLElement>(".fw-panel");
  #launcher = () => this.#root.querySelector<HTMLButtonElement>(".fw-launcher");

  #render() {
    const label = this.getAttribute("label") || "Feedback";
    const heading = this.getAttribute("title-text") || "Send feedback";
    const left = this.getAttribute("position") === "bottom-left";
    const askEmail = this.hasAttribute("ask-email");
    const askName = this.hasAttribute("ask-name");
    const types = feedbackTypes(this.getAttribute("types"));
    this.#root.innerHTML = `
      <style>${STYLES}</style>
      <button type="button" class="fw-launcher ${left ? "fw-left" : ""}" aria-haspopup="dialog" aria-expanded="false">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H8l-4 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        <span>${escapeHtml(label)}</span>
      </button>
      <form class="fw-panel ${left ? "fw-left" : ""}" role="dialog" aria-label="${escapeHtml(heading)}" hidden novalidate>
        <div class="fw-head">
          <strong>${escapeHtml(heading)}</strong>
          <button type="button" class="fw-x" data-act="close" aria-label="Close">×</button>
        </div>
        <label class="fw-label">What would you like to tell us?
          <textarea name="message" rows="5" maxlength="5000" required placeholder="What happened, or what would you like to see?"></textarea>
        </label>
        ${
          types.length
            ? `<fieldset class="fw-types"><legend>What is it about? <span class="fw-note">(optional)</span></legend>${types
                .map(
                  (t) =>
                    `<label class="fw-chip"><input type="radio" name="type" value="${escapeHtml(t)}"><span>${escapeHtml(t)}</span></label>`,
                )
                .join("")}</fieldset>`
            : ""
        }
        ${askName ? `<label class="fw-label">Your name (optional)<input name="name" maxlength="100" autocomplete="name"></label>` : ""}
        ${askEmail ? `<label class="fw-label">Your email (optional)<input name="email" type="email" maxlength="254" autocomplete="email"></label>` : ""}
        <div class="fw-shot">
          <button type="button" data-act="shot">Add a screenshot</button>
          <span class="fw-note">You can snip it and draw on it.</span>
        </div>
        <p class="fw-error" role="alert" hidden></p>
        <div class="fw-foot">
          <button type="button" data-act="close">Cancel</button>
          <button type="submit" class="fw-primary">Send</button>
        </div>
      </form>
      <p class="fw-toast ${left ? "fw-left" : ""}" role="status" hidden></p>`;
    this.#launcher()!.addEventListener("click", () =>
      this.#panel()!.hidden ? this.open() : this.close(),
    );
    const form = this.#panel() as HTMLFormElement;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.#send(form);
    });
    form.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "close") this.close();
      if (act === "shot") void this.#takeShot();
      if (act === "edit") void this.#edit();
      if (act === "drop") this.#setShot(null);
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
    this.#setShot(this.#shot);
  }

  /** The page as it looks now, without the widget, as a canvas of the visible part. */
  async #capture(): Promise<HTMLCanvasElement> {
    const { domToCanvas } = await import("modern-screenshot");
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const background = pageBackground();
    this.style.visibility = "hidden";
    try {
      const page = await domToCanvas(document.documentElement, {
        scale,
        filter: (node) => node !== this,
        backgroundColor: background,
        // Pages often load images from other sites; ones that can't be read are left out.
        fetch: { placeholderImage: "" },
        timeout: 15000,
      });
      // Where the private parts are now, while the page is as it was drawn.
      const boxes = this.#privateBoxes();
      // Keep what the user is looking at: the page scrolled to where they are.
      const view = document.createElement("canvas");
      view.width = Math.round(window.innerWidth * scale);
      view.height = Math.round(window.innerHeight * scale);
      const c = view.getContext("2d")!;
      // A page shorter than the window: the rest is its background, as the browser shows it.
      c.fillStyle = background;
      c.fillRect(0, 0, view.width, view.height);
      c.drawImage(
          page,
          Math.round(window.scrollX * scale),
          Math.round(window.scrollY * scale),
          view.width,
          view.height,
          0,
          0,
          view.width,
          view.height,
        );
      // Blurred before the user sees it, so they can't forget to snip around it.
      for (const r of privateRegions(boxes, window.innerWidth, window.innerHeight, scale)) {
        pixelate(c, r, Math.round(12 * scale));
      }
      return view;
    } finally {
      this.style.visibility = "";
    }
  }

  /** Boxes of the elements to blur: `[data-feedback-private]`, password fields, and the
   * site's own `private-selector`. A bad selector is reported and skipped, never ignored
   * silently with nothing blurred. */
  #privateBoxes(): DOMRect[] {
    const pick = (selector: string) => {
      try {
        return [...document.querySelectorAll(selector)];
      } catch {
        console.error(`[feedback-widget] private-selector isn't valid CSS: ${selector}`);
        return [];
      }
    };
    const own = this.privateSelector.trim();
    return [...pick('[data-feedback-private], input[type="password"]'), ...(own ? pick(own) : [])]
      .filter((el) => el !== this && !this.contains(el))
      .map((el) => el.getBoundingClientRect());
  }

  async #takeShot() {
    const button = this.#root.querySelector<HTMLButtonElement>('[data-act="shot"]');
    this.#error(null);
    try {
      if (button) {
        button.disabled = true;
        button.textContent = "Taking the screenshot…";
      }
      this.#base = await this.#capture();
      await this.#edit();
    } catch (err) {
      console.error("[feedback-widget] screenshot failed", err);
      this.#error("Couldn't take a screenshot of this page. You can still send your note.");
      this.#setShot(this.#shot);
    }
  }

  async #edit() {
    // A later edit carries on from the last result (its snip and drawing kept).
    const base = this.#shot ? await toCanvas(this.#shot) : this.#base;
    if (!base) return;
    this.#panel()!.hidden = true;
    const blob = await editScreenshot(this.#root, base);
    this.#panel()!.hidden = false;
    // Cancelling the first edit drops the screenshot; cancelling a later one keeps it.
    this.#setShot(blob ?? this.#shot);
  }

  #setShot(blob: Blob | null) {
    this.#shot = blob;
    if (this.#shotUrl) URL.revokeObjectURL(this.#shotUrl);
    this.#shotUrl = blob ? URL.createObjectURL(blob) : null;
    if (!blob) this.#base = null;
    const box = this.#root.querySelector<HTMLElement>(".fw-shot");
    if (!box) return;
    box.innerHTML = this.#shotUrl
      ? `<img src="${this.#shotUrl}" alt="Your screenshot">
         <span class="fw-shot-acts">
           <button type="button" data-act="edit">Snip or draw</button>
           <button type="button" data-act="drop">Remove</button>
         </span>`
      : `<button type="button" data-act="shot">Add a screenshot</button>
         <span class="fw-note">You can snip it and draw on it.</span>`;
  }

  #error(text: string | null) {
    const p = this.#root.querySelector<HTMLElement>(".fw-error");
    if (!p) return;
    p.textContent = text ?? "";
    p.hidden = !text;
  }

  async #send(form: HTMLFormElement) {
    if (this.#busy) return;
    const message = (form.elements.namedItem("message") as HTMLTextAreaElement).value.trim();
    if (!message) {
      this.#error("Write a few words first.");
      return;
    }
    if (!this.onSubmit && !this.endpoint) {
      this.#error("This widget has no endpoint set.");
      return;
    }
    const field = (name: string) =>
      (form.elements.namedItem(name) as HTMLInputElement | RadioNodeList | null)?.value.trim();
    const email = field("email");
    const name = field("name");
    const type = field("type");
    const body = new FormData();
    body.set("message", message);
    if (type) body.set("type", type);
    if (name) body.set("name", name);
    if (email) body.set("email", email);
    body.set("page", location.origin + location.pathname);
    body.set("title", document.title);
    body.set("userAgent", navigator.userAgent);
    body.set("viewport", `${window.innerWidth}x${window.innerHeight}`);
    if (this.extra) body.set("extra", JSON.stringify(this.extra));
    if (this.#shot) body.set("screenshot", this.#shot, "screenshot.png");

    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    this.#busy = true;
    submit.disabled = true;
    submit.textContent = "Sending…";
    this.#error(null);
    try {
      await sendFeedback(body, this);
      const detail: FeedbackSentDetail = { message, screenshot: !!this.#shot };
      form.reset();
      this.#setShot(null);
      this.close();
      this.#toast("Thanks! Your feedback was sent.");
      this.dispatchEvent(new CustomEvent("feedback-sent", { detail, bubbles: true, composed: true }));
    } catch (err) {
      this.#error(failureText(err));
      this.dispatchEvent(new CustomEvent("feedback-error", { detail: err, bubbles: true, composed: true }));
    } finally {
      this.#busy = false;
      submit.disabled = false;
      submit.textContent = "Send";
    }
  }

  #toast(text: string) {
    const t = this.#root.querySelector<HTMLElement>(".fw-toast");
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    setTimeout(() => (t.hidden = true), 4000);
  }
}

/** The colour behind the page: the html element's, else the body's (as browsers paint it). */
function pageBackground(): string {
  const clear = (c: string) => !c || c === "transparent" || c === "rgba(0, 0, 0, 0)";
  const html = getComputedStyle(document.documentElement).backgroundColor;
  if (!clear(html)) return html;
  const body = document.body ? getComputedStyle(document.body).backgroundColor : "";
  return clear(body) ? "#ffffff" : body;
}

async function toCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "feedback-widget": FeedbackWidgetElement;
  }
}

/** Pixelates part of the canvas: shrunk (averaging the pixels) and drawn back large. */
function pixelate(c: CanvasRenderingContext2D, r: Rect, block: number) {
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.ceil(r.w / block));
  small.height = Math.max(1, Math.ceil(r.h / block));
  small.getContext("2d")!.drawImage(c.canvas, r.x, r.y, r.w, r.h, 0, 0, small.width, small.height);
  c.save();
  c.imageSmoothingEnabled = false;
  c.drawImage(small, 0, 0, small.width, small.height, r.x, r.y, r.w, r.h);
  c.restore();
}
