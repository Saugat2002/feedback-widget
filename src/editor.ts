/** The screenshot editor: snip (crop) the screenshot and draw on it, full screen inside the
 * widget's shadow root. `editScreenshot` resolves with the finished image, or null when the
 * user cancels. */

import { arrowHead, clampRect, fitScale, type Point, type Rect, rectFrom, toImagePoint } from "./geometry";

export type Tool = "snip" | "pen" | "box" | "arrow" | "highlight";

type Shape =
  | { kind: "pen"; color: string; width: number; points: Point[] }
  | { kind: "box" | "highlight"; color: string; width: number; rect: Rect }
  | { kind: "arrow"; color: string; width: number; from: Point; to: Point };

/** What undo takes back: a shape, or a snip (with the view before it). */
type Step = { shape: Shape } | { crop: Rect };

export const COLORS = ["#e5484d", "#ffb224", "#0091ff", "#1c1c1c"] as const;
const TOOLS: { id: Tool; label: string }[] = [
  { id: "snip", label: "Snip" },
  { id: "pen", label: "Pen" },
  { id: "box", label: "Box" },
  { id: "arrow", label: "Arrow" },
  { id: "highlight", label: "Highlight" },
];
/** The longest side of the image sent, in pixels; larger snips are scaled down. */
const MAX_SIDE = 2400;

export function editScreenshot(root: ShadowRoot, base: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "fw-editor";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Edit screenshot");
    overlay.innerHTML = `
      <div class="fw-toolbar">
        <div class="fw-group" role="toolbar" aria-label="Tools">
          ${TOOLS.map((t) => `<button type="button" data-tool="${t.id}" aria-pressed="false">${t.label}</button>`).join("")}
        </div>
        <div class="fw-group" role="radiogroup" aria-label="Colour">
          ${COLORS.map((c, i) => `<button type="button" class="fw-swatch" data-color="${c}" role="radio" aria-checked="${i === 0}" aria-label="Colour ${i + 1}" style="--c:${c}"></button>`).join("")}
        </div>
        <div class="fw-group">
          <button type="button" data-act="undo">Undo</button>
          <button type="button" data-act="clear">Start over</button>
        </div>
        <div class="fw-group fw-end">
          <button type="button" data-act="cancel">Cancel</button>
          <button type="button" data-act="done" class="fw-primary">Done</button>
        </div>
      </div>
      <p class="fw-hint" aria-live="polite"></p>
      <div class="fw-stage"><canvas></canvas></div>`;
    root.appendChild(overlay);

    const canvas = overlay.querySelector("canvas")!;
    const ctx = canvas.getContext("2d")!;
    const hint = overlay.querySelector<HTMLParagraphElement>(".fw-hint")!;
    const stage = overlay.querySelector<HTMLDivElement>(".fw-stage")!;
    const full: Rect = { x: 0, y: 0, w: base.width, h: base.height };

    let view: Rect = { ...full };
    let tool: Tool = "snip";
    let color: string = COLORS[0];
    const shapes: Shape[] = [];
    const steps: Step[] = [];
    let draft: Shape | null = null;
    let dragStart: Point = { x: 0, y: 0 };
    let snipFrom: Point | null = null;
    let snipTo: Point | null = null;

    const HINTS: Record<Tool, string> = {
      snip: "Drag over the part of the page to keep.",
      pen: "Draw freely.",
      box: "Drag to draw a box.",
      arrow: "Drag from where the arrow starts to where it points.",
      highlight: "Drag over what to highlight.",
    };

    function setTool(next: Tool) {
      tool = next;
      overlay.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.tool === next));
      });
      hint.textContent = HINTS[next];
      canvas.style.cursor = "crosshair";
    }

    /** Fit the shown part of the screenshot in the space under the toolbar. */
    function layout() {
      const box = stage.getBoundingClientRect();
      const s = fitScale(view.w, view.h, Math.max(box.width, 50), Math.max(box.height, 50));
      canvas.width = Math.round(view.w);
      canvas.height = Math.round(view.h);
      canvas.style.width = `${Math.round(view.w * s)}px`;
      canvas.style.height = `${Math.round(view.h * s)}px`;
      render();
    }

    /** Image pixels per screen pixel, so strokes look the same size whatever the zoom. */
    const pxPerScreen = () => view.w / Math.max(canvas.getBoundingClientRect().width, 1);

    function drawShape(c: CanvasRenderingContext2D, s: Shape) {
      c.save();
      c.strokeStyle = s.color;
      c.fillStyle = s.color;
      c.lineWidth = s.width;
      c.lineCap = "round";
      c.lineJoin = "round";
      if (s.kind === "pen") {
        c.beginPath();
        s.points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
        c.stroke();
      } else if (s.kind === "arrow") {
        const [l, r] = arrowHead(s.from, s.to, Math.max(s.width * 5, 14));
        c.beginPath();
        c.moveTo(s.from.x, s.from.y);
        c.lineTo(s.to.x, s.to.y);
        c.moveTo(l.x, l.y);
        c.lineTo(s.to.x, s.to.y);
        c.lineTo(r.x, r.y);
        c.stroke();
      } else if (s.kind === "box") {
        c.strokeRect(s.rect.x, s.rect.y, s.rect.w, s.rect.h);
      } else {
        c.globalAlpha = 0.35;
        c.fillRect(s.rect.x, s.rect.y, s.rect.w, s.rect.h);
      }
      c.restore();
    }

    /** The screenshot's `area` with every shape on it, drawn onto `c` at `scale`. */
    function paint(c: CanvasRenderingContext2D, area: Rect, scale: number) {
      c.save();
      c.scale(scale, scale);
      c.drawImage(base, area.x, area.y, area.w, area.h, 0, 0, area.w, area.h);
      c.translate(-area.x, -area.y);
      for (const s of shapes) drawShape(c, s);
      if (draft) drawShape(c, draft);
      c.restore();
    }

    function render() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      paint(ctx, view, 1);
      if (snipFrom && snipTo) {
        // Dim everything but the area being snipped.
        const r = rectFrom(snipFrom, snipTo);
        ctx.save();
        ctx.translate(-view.x, -view.y);
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.beginPath();
        ctx.rect(view.x, view.y, view.w, view.h);
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill("evenodd");
        ctx.setLineDash([8 * pxPerScreen(), 6 * pxPerScreen()]);
        ctx.lineWidth = 2 * pxPerScreen();
        ctx.strokeStyle = "#fff";
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      }
    }

    const at = (e: PointerEvent) =>
      toImagePoint({ x: e.clientX, y: e.clientY }, canvas.getBoundingClientRect(), view);

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      const p = at(e);
      dragStart = p;
      const width = 4 * pxPerScreen();
      if (tool === "snip") {
        snipFrom = snipTo = p;
      } else if (tool === "pen") {
        draft = { kind: "pen", color, width, points: [p] };
      } else if (tool === "arrow") {
        draft = { kind: "arrow", color, width, from: p, to: p };
      } else {
        draft = { kind: tool, color, width, rect: { x: p.x, y: p.y, w: 0, h: 0 } };
      }
      render();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!draft && !snipFrom) return;
      const p = at(e);
      if (snipFrom) snipTo = p;
      else if (draft?.kind === "pen") draft.points.push(p);
      else if (draft?.kind === "arrow") draft.to = p;
      else if (draft) draft.rect = rectFrom(dragStart, p);
      render();
    });

    const finish = () => {
      const minSide = 6 * pxPerScreen();
      if (snipFrom && snipTo) {
        const r = clampRect(rectFrom(snipFrom, snipTo), view);
        if (r && r.w >= minSide && r.h >= minSide) {
          steps.push({ crop: view });
          view = r;
          setTool("pen"); // snipped: drawing is what usually comes next
        }
        snipFrom = snipTo = null;
        layout();
        return;
      }
      if (draft) {
        const tiny =
          (draft.kind === "box" || draft.kind === "highlight") &&
          (draft.rect.w < minSide || draft.rect.h < minSide);
        const dot =
          draft.kind === "arrow" && Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) < minSide;
        if (!tiny && !dot) {
          shapes.push(draft);
          steps.push({ shape: draft });
        }
        draft = null;
        render();
      }
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);

    function undo() {
      const last = steps.pop();
      if (!last) return;
      if ("crop" in last) view = last.crop;
      else shapes.splice(shapes.indexOf(last.shape), 1);
      layout();
    }

    function close(result: Blob | null) {
      window.removeEventListener("resize", layout);
      overlay.removeEventListener("keydown", onKey);
      overlay.remove();
      resolve(result);
    }

    function done() {
      const scale = fitScale(view.w, view.h, MAX_SIDE, MAX_SIDE);
      const out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(view.w * scale));
      out.height = Math.max(1, Math.round(view.h * scale));
      paint(out.getContext("2d")!, view, scale);
      out.toBlob((blob) => close(blob), "image/png");
    }

    overlay.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (!b) return;
      if (b.dataset.tool) setTool(b.dataset.tool as Tool);
      if (b.dataset.color) {
        color = b.dataset.color;
        overlay.querySelectorAll("[data-color]").forEach((s) => {
          s.setAttribute("aria-checked", String(s === b));
        });
      }
      if (b.dataset.act === "undo") undo();
      if (b.dataset.act === "clear") {
        shapes.length = 0;
        steps.length = 0;
        view = { ...full };
        setTool("snip");
        layout();
      }
      if (b.dataset.act === "cancel") close(null);
      if (b.dataset.act === "done") done();
    });

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    }
    overlay.addEventListener("keydown", onKey);
    window.addEventListener("resize", layout);

    setTool("snip");
    requestAnimationFrame(() => {
      layout();
      overlay.querySelector<HTMLButtonElement>('[data-act="done"]')?.focus();
    });
  });
}
