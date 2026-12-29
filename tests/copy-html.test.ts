import { describe, expect, it } from "vitest";
import { toHtml } from "@/lib/medplan/template";

/** [size, text] of each line, as Notes sees them. */
const lines = (note: string) =>
  [...toHtml(note).matchAll(/<(\w+) style="font-size:(\d+)px[^>]*>(.*?)<\/\1>/g)].map((m) => [Number(m[2]), m[3]]);

describe("copying a med plan", () => {
  it("gives exactly one line the largest size, which Notes needs for a Title", () => {
    expect(lines("# Mission\nBody\n\n# Medcon\n## Target\n### Sub\n# EMS")).toEqual([
      [24, "Mission"],
      [14, "Body"],
      [14, "<br>"],
      [18, "Medcon"],
      [18, "Target"],
      [16, "Sub"],
      [18, "EMS"],
    ]);
  });

  it("sizes every line, so the page's own styles can't", () => {
    expect(toHtml("# A\n\n  b **c** <d>")).not.toMatch(/<(h\d|div)>/);
    expect(toHtml("  b **c** <d>")).toContain("&nbsp;&nbsp;b <b>c</b> &lt;d&gt;");
  });
});
