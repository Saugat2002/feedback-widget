import { describe, expect, it } from "vitest";

import { errorText } from "../src/errors";

describe("errorText", () => {
  it("reads this package's, Django REST framework's and common shapes", () => {
    expect(errorText({ error: "Too long." }, 400)).toBe("Too long.");
    expect(errorText({ screenshot: ["The screenshot must be a PNG, JPEG or WebP image."] }, 400)).toBe(
      "The screenshot must be a PNG, JPEG or WebP image.",
    );
    expect(errorText({ message: "Nope" }, 422)).toBe("Nope");
    expect(errorText(null, 400)).toBe("The server answered 400.");
    expect(errorText(null, 502)).toBe("Couldn't send. Please try again later.");
  });

  it("says to sign in rather than showing auth jargon", () => {
    expect(errorText({ detail: "Authentication credentials were not provided." }, 401)).toBe(
      "Please sign in to send feedback.",
    );
    expect(errorText({ detail: "Missing X-Requested-With header." }, 403)).toBe("Missing X-Requested-With header.");
    expect(errorText({ detail: "Request was throttled." }, 429)).toMatch(/wait a minute/);
  });
});
