import { beforeEach, describe, expect, it } from "vitest";
import { generateFacilityPlan, getPlanFields } from "@/app/(app)/missions/[id]/facility-actions";
import { saveLocalEms, savePlanFields } from "@/app/(app)/missions/actions";
import { db } from "@/lib/db";
import { DEFAULT_MEDPLAN_TEMPLATE, MEDPLAN_TEMPLATE_KEY } from "@/lib/medplan/default-template";
import { FIELD_MEDPLAN_TEMPLATE } from "@/lib/medplan/field-template";
import { templateNames } from "@/lib/medplan/template";
import { createUser, resetDatabase, signInAs } from "./helpers/data";

beforeEach(async () => {
  await resetDatabase();
  await createUser({ sub: "boss", email: "boss@example.org", name: "Boss", roles: ["administrator"] });
  await signInAs({ sub: "boss", email: "boss@example.org" });
  await db.mission.create({ data: { id: "m", name: "Mission" } });
  await db.personnel.create({ data: { id: "p", name: "Jordan Reyes" } });
});

const useTemplate = (value: string) =>
  db.appSetting.upsert({ where: { key: MEDPLAN_TEMPLATE_KEY }, update: { value }, create: { key: MEDPLAN_TEMPLATE_KEY, value } });
const missing = async () => (await getPlanFields("m"))?.missing;
const addLocation = (kind: "TARGET" | "LZ") =>
  db.missionLocation.create({ data: { missionId: "m", kind, address: "1 Elm St, Sampletown, MA 01234, USA", lat: 42.1, lng: -71.5 } });
async function addFacilities() {
  for (const [slug, isAeromedical] of [["hospital", false], ["aeromedical", true]] as const) {
    await db.facilityCategory.create({
      data: {
        id: slug,
        slug,
        name: slug,
        noteLabel: slug,
        isAeromedical,
        facilities: { create: { name: `The ${slug}`, address: "2 Oak St, Bigcity, MA", lat: 42.2, lng: -71.6 } },
      },
    });
  }
}

describe("what the template needs", () => {
  it("reads names printed or repeated over, not ones that only leave something out", () => {
    expect([...templateNames("{{a}} {{#b}}{{c}}{{/b}} {{^d}}none{{/d}}")]).toEqual(["a", "b", "c"]);
    expect(() => templateNames("{{#a}}")).toThrow();
  });

  it("covers everything an empty mission lacks", async () => {
    await addFacilities();
    await useTemplate(FIELD_MEDPLAN_TEMPLATE);
    expect(await missing()).toEqual([
      "target",
      "goTime",
      "medcon",
      "comms",
      "localEmsName",
      "localEmsDispatchPhone",
      "localEmsPocName",
      "localEmsPocPhone",
      "crew",
      "staging",
      "lz",
    ]);
  });

  it("asks only for what the template prints", async () => {
    await addFacilities();
    await useTemplate("# {{missionName}}\n{{#comms}}{{comms}}{{/comms}}");
    expect(await missing()).toEqual(["target", "comms"]);
  });

  it("falls back like the plan does when the template is broken", async () => {
    await useTemplate("{{#comms}}");
    const broken = await missing();
    await useTemplate(DEFAULT_MEDPLAN_TEMPLATE);
    expect(await missing()).toEqual(broken);
  });

  it("follows the mission as it is filled in", async () => {
    await useTemplate("{{crewSummary}}{{#facility.aeromedical}}{{lzCoords}}{{/facility.aeromedical}}{{#medcon}}{{name}}{{/medcon}}");
    await addLocation("TARGET");
    // No aeromedical base on file, so no LZ would be printed.
    expect(await missing()).toEqual(["medcon", "crew"]);
    await addFacilities();
    expect(await missing()).toEqual(["medcon", "crew", "lz"]);
    await db.mission.update({ where: { id: "m" }, data: { facilityChoices: { aeromedical: "none" } } });
    expect(await missing()).toEqual(["medcon", "crew"]);

    const crew = await db.missionCrew.create({ data: { missionId: "m", name: "M-1" } });
    await db.missionCrew.create({ data: { missionId: "m", name: "M-2" } });
    expect(await missing()).toEqual(["medcon", "crewMembers"]);
    await db.missionAssignment.create({ data: { missionId: "m", personnelId: "p", crewId: crew.id, role: "Medical Director" } });
    expect(await missing()).toEqual([]);
  });

  it("offers the town's Local EMS details for the empty fields", async () => {
    await addLocation("TARGET");
    await db.municipality.create({
      data: { name: "Sampletown", state: "MA", key: "sampletown|MA", localEmsName: "Sampletown EMS" },
    });
    expect((await getPlanFields("m"))?.suggested).toEqual({ town: "Sampletown", ems: { localEmsName: "Sampletown EMS" } });
  });
});

describe("filling in the checklist", () => {
  it("saves what was typed and leaves empty fields alone", async () => {
    await db.mission.update({ where: { id: "m" }, data: { comms: "Keep" } });
    expect(
      await savePlanFields("m", { goTime: "2026-12-30T06:00", medcon: "p", comms: " ", localEmsDispatchPhone: "5555550100" }),
    ).toEqual({ ok: true });
    const mission = await db.mission.findUniqueOrThrow({ where: { id: "m" }, include: { medicalDirectors: true } });
    expect(mission).toMatchObject({ comms: "Keep", localEmsDispatchPhone: "(555) 555-0100", medicalDirectors: [{ personnelId: "p" }] });
    expect(mission.goTime).not.toBeNull();
    expect(await savePlanFields("m", { goTime: "soon" })).toMatchObject({ ok: false });
    expect(await savePlanFields("m", { medcon: "gone" })).toMatchObject({ ok: false });
  });

  it("sets staging without touching the rest of Local EMS", async () => {
    await db.mission.update({ where: { id: "m" }, data: { localEmsName: "Sampletown EMS", localEmsPocPhone: "(555) 555-0100" } });
    const data = new FormData();
    for (const [k, v] of Object.entries({ missionId: "m", stagingName: "Station 2", stagingAddress: "" })) data.set(k, v);
    expect(await saveLocalEms(null, data)).toEqual({ ok: true });
    expect(await db.mission.findUniqueOrThrow({ where: { id: "m" } })).toMatchObject({
      localEmsName: "Sampletown EMS",
      localEmsPocPhone: "(555) 555-0100",
      localEmsStagingName: "Station 2",
    });
  });

  it("needs permission to edit the mission", async () => {
    await createUser({ sub: "viewer", email: "viewer@example.org", roles: ["observer"] });
    await signInAs({ sub: "viewer", email: "viewer@example.org" });
    expect(await savePlanFields("m", { comms: "x" })).toMatchObject({ ok: false });
  });
});

describe("generating with fields left blank", () => {
  beforeEach(async () => {
    await addFacilities();
    await addLocation("TARGET");
  });

  it("remembers them until they are filled in and cleared again", async () => {
    await useTemplate("{{comms}}{{goTime}}{{localEmsName}}");
    expect(await generateFacilityPlan("m", ["comms", "goTime", "nonsense"])).toMatchObject({ ok: true });
    expect(await getPlanFields("m")).toMatchObject({
      missing: ["goTime", "comms", "localEmsName"],
      blank: ["goTime", "comms"],
    });

    await savePlanFields("m", { comms: "STOP1" });
    await generateFacilityPlan("m");
    await db.mission.update({ where: { id: "m" }, data: { comms: "" } });
    expect(await getPlanFields("m")).toMatchObject({ blank: ["goTime"] });
  });

  it("prints the town's notes where the template asks for them", async () => {
    await db.municipality.create({
      data: {
        name: "Sampletown",
        state: "MA",
        key: "sampletown|MA",
        notes: { create: [{ text: "Channel 3" }] },
      },
    });
    await useTemplate("{{#townNotes}}\n## Notes\n{{townNotes}}\n{{/townNotes}}");
    expect(await generateFacilityPlan("m")).toMatchObject({ ok: true, content: "## Notes\nChannel 3\n" });
    await useTemplate(FIELD_MEDPLAN_TEMPLATE);
    const plan = await generateFacilityPlan("m");
    expect(plan.ok && plan.content).not.toContain("Channel 3");
  });
});
