/** The type chips: the `types` attribute, comma-separated; absent = Bug, Idea, Question;
 * empty = none. */
export function feedbackTypes(attr: string | null): string[] {
  if (attr === null) return ["Bug", "Idea", "Question"];
  return attr
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
}
