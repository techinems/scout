import { describe, expect, it } from "vitest";
import { DEFAULT_MEDPLAN_TEMPLATE } from "@/lib/medplan/default-template";
import { FIELD_MEDPLAN_TEMPLATE } from "@/lib/medplan/field-template";
import { buildPicker, facilityContext, type Candidate, type PlanSnapshot } from "@/lib/medplan/plan";
import { renderTemplate } from "@/lib/medplan/template";

const center = (id: string, level: string | undefined, extras: string, minutes: number): Candidate => ({
  id,
  name: `Center ${id}`,
  categorySlug: "trauma-center",
  traumaLevel: level,
  extras,
  address: "1 Oak St, Sampletown, MA",
  phone: "",
  eta: `${minutes} min / 5 mi`,
  etaShort: `${minutes} min`,
  air: "",
  airMin: "",
});
const plan = (...candidates: Candidate[]): PlanSnapshot => ({
  version: 1,
  context: {},
  lz: null,
  categories: [
    { id: "t", slug: "trauma-center", name: "Trauma Center", label: "TRAUMA", isAero: false, candidates },
    { id: "h", slug: "hospital", name: "Hospital", label: "HOSPITAL", isAero: false, candidates },
  ],
});
const near = center("near", "II", "Lvl II, helipad", 10);
const far = center("far", "I", "Lvl I", 40);

describe("a trauma center that isn't Level I", () => {
  it("says so in the plan, whichever template is used", () => {
    const context = facilityContext(plan(near, far), {});
    expect(renderTemplate(FIELD_MEDPLAN_TEMPLATE, context)).toContain("## Trauma\nCenter near (Level II, not Level I)\n");
    expect(renderTemplate(DEFAULT_MEDPLAN_TEMPLATE, context)).toContain(
      "**TRAUMA**: Center near (Level II, not Level I) (helipad)",
    );
  });

  it("is flagged on the card with the closest Level I", () => {
    const [trauma] = buildPicker(plan(near, far), {});
    expect(trauma.warning).toBe("Level II, not Level I. Closest Level I: Center far, 40 min.");
    expect(trauma.options.map((o) => o.label)).toEqual(["Center near — 10 min · Level II", "Center far — 40 min · Level I"]);
    expect(buildPicker(plan(near), {})[0].warning).toBe("Level II, not Level I. No Level I on file.");
  });

  it("is still recognized in plans made before levels were kept", () => {
    const old = { ...near, traumaLevel: undefined };
    expect(renderTemplate("{{#facilities}}{{name}}{{/facilities}}", facilityContext(plan(old), {}))).toContain("not Level I");
  });

  it("leaves a Level I, and the Hospital row, alone", () => {
    const picked = facilityContext(plan(near, far), { t: "far" }) as { facility: Record<string, { name: string; extras: string }> };
    expect(picked.facility.traumaCenter).toMatchObject({ name: "Center far", extras: "Lvl I" });
    expect(picked.facility.hospital.name).toBe("Center near");
    const [trauma, hospital] = buildPicker(plan(near, far), { t: "far" });
    expect([trauma.warning, hospital.warning]).toEqual(["", ""]);
  });

  it("offers the closest Level I however many are nearer", () => {
    const many = Array.from({ length: 8 }, (_, i) => center(`n${i}`, "II", "Lvl II", i + 1));
    expect(buildPicker(plan(...many, far), {})[0].options.map((o) => o.id)).toContain("far");
  });

  it("warns on the card, not in the plan, when no level is on file", () => {
    const unknown = center("x", "", "helipad", 5);
    expect(buildPicker(plan(unknown), {})[0].warning).toContain("No trauma level on file");
    expect(renderTemplate("{{#facilities}}{{name}}{{/facilities}}", facilityContext(plan(unknown), {}))).toBe("Center x\n");
  });
});
