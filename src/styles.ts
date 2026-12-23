/** The widget's CSS, inside its shadow root so the page's styles and its own never mix.
 * Sites restyle it with these custom properties on `feedback-widget`:
 * --fw-accent, --fw-accent-text, --fw-font, --fw-radius, --fw-z. */
export const STYLES = `
:host {
  --_accent: var(--fw-accent, #1c1c1c);
  --_accent-text: var(--fw-accent-text, #fff);
  --_font: var(--fw-font, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  --_radius: var(--fw-radius, 12px);
  --_z: var(--fw-z, 2147483000);
  all: initial;
  font-family: var(--_font);
}
*, *::before, *::after { box-sizing: border-box; }
button { font: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible, input:focus-visible {
  outline: 2px solid var(--_accent); outline-offset: 2px;
}
[hidden] { display: none !important; }

.fw-launcher {
  position: fixed; right: 20px; bottom: 20px; z-index: var(--_z);
  display: inline-flex; align-items: center; gap: 8px;
  padding: 10px 16px; border: 0; border-radius: 999px;
  background: var(--_accent); color: var(--_accent-text);
  font-size: 14px; font-weight: 600; box-shadow: 0 6px 20px rgba(0,0,0,.18);
}
.fw-launcher svg { width: 18px; height: 18px; }
.fw-left { right: auto; left: 20px; }

.fw-panel {
  position: fixed; right: 20px; bottom: 76px; z-index: var(--_z);
  width: min(380px, calc(100vw - 40px)); max-height: calc(100vh - 100px); overflow: auto;
  display: flex; flex-direction: column; gap: 12px; padding: 18px;
  background: #fff; color: #1c1c1c; border: 1px solid #e4e2dc; border-radius: var(--_radius);
  box-shadow: 0 16px 48px rgba(0,0,0,.2); font-size: 14px; line-height: 1.45;
}
.fw-panel.fw-left, .fw-toast.fw-left { right: auto; left: 20px; }
.fw-head { display: flex; align-items: center; justify-content: space-between; font-size: 16px; }
.fw-x { border: 0; background: none; font-size: 22px; line-height: 1; color: #6b6b6b; padding: 0 4px; }
.fw-label { display: flex; flex-direction: column; gap: 6px; color: #444; font-size: 13px; }
textarea, input {
  width: 100%; padding: 9px 11px; border: 1px solid #d9d6ce; border-radius: 8px;
  font: inherit; font-size: 14px; color: #1c1c1c; background: #fff; resize: vertical;
}
.fw-shot { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.fw-shot img { width: 96px; max-height: 72px; object-fit: cover; border: 1px solid #e4e2dc; border-radius: 6px; }
.fw-shot-acts { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.fw-note { color: #777; font-size: 12px; }
.fw-panel button[data-act], .fw-editor button {
  padding: 7px 12px; border: 1px solid #d9d6ce; border-radius: 8px; background: #fff; color: #1c1c1c; font-size: 13px;
}
.fw-shot-acts button { padding: 3px 8px; font-size: 12px; }
.fw-panel .fw-x[data-act] { border: 0; padding: 0 4px; font-size: 22px; }
.fw-types { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; border: 0; }
.fw-types legend { padding: 0; margin-bottom: 6px; color: #444; font-size: 13px; }
.fw-chip { position: relative; }
.fw-chip input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.fw-chip span { display: inline-block; padding: 5px 12px; border: 1px solid #d9d6ce; border-radius: 999px; font-size: 13px; color: #1c1c1c; cursor: pointer; }
.fw-chip input:checked + span { background: var(--_accent); color: var(--_accent-text); border-color: var(--_accent); }
.fw-chip input:focus-visible + span { outline: 2px solid var(--_accent); outline-offset: 2px; }
.fw-error { margin: 0; color: #c2272d; font-size: 13px; }
.fw-foot { display: flex; justify-content: flex-end; gap: 8px; }
button.fw-primary { border: 0; padding: 8px 16px; border-radius: 8px; background: var(--_accent); color: var(--_accent-text); font-weight: 600; }
button:disabled { opacity: .6; cursor: default; }

.fw-toast {
  position: fixed; right: 20px; bottom: 76px; z-index: var(--_z); margin: 0;
  padding: 10px 14px; border-radius: 10px; background: #1c1c1c; color: #fff; font-size: 14px;
  box-shadow: 0 8px 24px rgba(0,0,0,.2);
}

.fw-editor {
  position: fixed; inset: 0; z-index: calc(var(--_z) + 1);
  display: flex; flex-direction: column; background: #161616; color: #fff; font-size: 13px;
}
.fw-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; padding: 12px 16px; background: #111; }
.fw-group { display: flex; align-items: center; gap: 6px; }
.fw-end { margin-left: auto; }
.fw-editor button { background: #2a2a2a; color: #fff; border-color: #444; }
.fw-editor button[aria-pressed="true"] { background: #fff; color: #111; border-color: #fff; }
.fw-editor button.fw-primary { background: var(--_accent); color: var(--_accent-text); }
.fw-swatch { width: 24px; height: 24px; padding: 0 !important; border-radius: 50% !important; background: var(--c) !important; border: 2px solid #444 !important; }
.fw-swatch[aria-checked="true"] { border-color: #fff !important; box-shadow: 0 0 0 2px #111, 0 0 0 4px #fff; }
.fw-hint { margin: 0; padding: 6px 16px; color: #cfcfcf; }
.fw-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 8px 16px 16px; }
.fw-stage canvas { display: block; touch-action: none; box-shadow: 0 8px 32px rgba(0,0,0,.5); background: #fff; }
`;
