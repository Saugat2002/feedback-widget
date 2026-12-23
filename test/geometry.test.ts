import { describe, expect, it } from "vitest";

import { arrowHead, clampRect, fitScale, privateRegions, rectFrom, toImagePoint } from "../src/geometry";
import { feedbackTypes } from "../src/options";

describe("geometry", () => {
  it("makes a rectangle from a drag in any direction", () => {
    expect(rectFrom({ x: 50, y: 40 }, { x: 10, y: 100 })).toEqual({ x: 10, y: 40, w: 40, h: 60 });
  });

  it("keeps a snip inside the image", () => {
    const image = { x: 0, y: 0, w: 100, h: 80 };
    expect(clampRect({ x: -10, y: 70, w: 50, h: 30 }, image)).toEqual({ x: 0, y: 70, w: 40, h: 10 });
    expect(clampRect({ x: 200, y: 0, w: 5, h: 5 }, image)).toBeNull();
  });

  it("fits without enlarging", () => {
    expect(fitScale(2000, 1000, 1000, 1000)).toBe(0.5);
    expect(fitScale(200, 100, 1000, 1000)).toBe(1);
  });

  it("maps a click on the shown canvas to image pixels of the snipped view", () => {
    const box = { left: 100, top: 50, width: 400, height: 200 };
    const view = { x: 1000, y: 500, w: 800, h: 400 }; // shown at half size
    expect(toImagePoint({ x: 300, y: 150 }, box, view)).toEqual({ x: 1400, y: 700 });
  });

  it("draws arrow heads back from the tip", () => {
    const [l, r] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(l.x).toBeLessThan(100);
    expect(r.x).toBeLessThan(100);
    expect(l.y).toBeCloseTo(-r.y);
  });
});

describe("private parts of the page", () => {
  it("are padded, cut to the window and scaled to screenshot pixels", () => {
    const boxes = [
      { left: 10, top: 20, width: 100, height: 16 }, // on screen
      { left: 780, top: 590, width: 50, height: 40 }, // partly off the corner
      { left: 0, top: 900, width: 100, height: 20 }, // scrolled out of view
      { left: 5, top: 5, width: 0, height: 0 }, // hidden (display: none)
    ];
    expect(privateRegions(boxes, 800, 600, 2)).toEqual([
      { x: 14, y: 34, w: 212, h: 44 },
      { x: 1554, y: 1174, w: 46, h: 26 },
    ]);
  });
});

describe("feedback types", () => {
  it("default to Bug, Idea, Question; empty hides them; trims and caps the list", () => {
    expect(feedbackTypes(null)).toEqual(["Bug", "Idea", "Question"]);
    expect(feedbackTypes("")).toEqual([]);
    expect(feedbackTypes(" Bug , Praise,, ")).toEqual(["Bug", "Praise"]);
    expect(feedbackTypes("a,b,c,d,e,f,g,h,i,j")).toHaveLength(8);
  });
});
