import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteMunicipality,
  lookUpTown,
  saveMunicipality,
  saveMunicipalityNote,
} from "@/app/(app)/municipalities/actions";
import { fillTownEms, saveLocalEms, saveLocation, savePlanFields } from "@/app/(app)/missions/actions";
import { db } from "@/lib/db";
import { emsToFill, emsToLearn, townKey, townOf } from "@/lib/municipality";
import { createUser, resetDatabase, signInAs } from "./helpers/data";

const ems = (localEmsName = "", localEmsDispatchPhone = "") => ({ localEmsName, localEmsDispatchPhone });
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

describe("finding the town in an address", () => {
  it.each([
    ["123 Main St, Sampletown, MA 01234, USA", "Sampletown", "MA"],
    ["123 Main St, Sampletown, MA", "Sampletown", "MA"],
    ["Sampletown, MA", "Sampletown", "MA"],
  ])("reads %s", (address, name, state) => {
    expect(townOf(address)).toEqual({ name, state });
  });

  it.each(["123 Main St", "123 Main St, MA", "HS field, by the gate", "123 Main St, Sampletown, 01234", ""])(
    "finds none in %j",
    (address) => expect(townOf(address)).toBeNull(),
  );

  it("treats spellings of one town as the same", () => {
    const key = townKey({ name: "St. Albans", state: "VT" });
    for (const name of ["st albans", "Town of St. Albans", " ST.  ALBANS "]) {
      expect(townKey({ name, state: "vt" })).toBe(key);
    }
    expect(townKey({ name: "St. Albans", state: "ME" })).not.toBe(key);
  });
});

describe("a town's EMS agency", () => {
  const A = "(555) 555-0100";
  const B = "(555) 555-0199";
  const town = ems("Sampletown EMS", A);

  it("fills what a mission lacks and never mixes two agencies", () => {
    expect(emsToFill(ems(), town)).toEqual(town);
    expect(emsToFill(town, town)).toEqual({});
    expect(emsToFill(ems("sampletown ems"), town)).toEqual({ localEmsDispatchPhone: A });
    expect(emsToFill(ems("", A), town)).toEqual({ localEmsName: "Sampletown EMS" });
    expect(emsToFill(ems("Other EMS"), town)).toEqual({});
    expect(emsToFill(ems("", B), town)).toEqual({});
    expect(emsToFill(ems("Other EMS"), ems("", A))).toEqual({});
  });

  it("is learned from a mission, replacing one only when allowed", () => {
    expect(emsToLearn(ems(), town, false)).toEqual(town);
    expect(emsToLearn(ems("Sampletown EMS"), town, false)).toEqual({ localEmsDispatchPhone: A });
    expect(emsToLearn(town, ems("Other EMS", B), false)).toEqual({});
    expect(emsToLearn(town, ems("Sampletown EMS", B), false)).toEqual({});
    expect(emsToLearn(ems("", A), ems("Other EMS", B), false)).toEqual({});
    // The old agency's number doesn't stay behind.
    expect(emsToLearn(town, ems("Other EMS"), true)).toEqual(ems("Other EMS"));
    expect(emsToLearn(town, ems("Sampletown EMS", B), true)).toEqual({ localEmsDispatchPhone: B });
    // Clearing a mission's details says nothing about the town.
    expect(emsToLearn(town, ems(), true)).toEqual({});
    expect(emsToLearn(town, ems("Sampletown EMS"), true)).toEqual({});
    expect(emsToLearn(ems(), ems("", A), true)).toEqual({});
  });
});

describe("municipality notes", () => {
  beforeEach(async () => {
    await resetDatabase();
    await createUser({ sub: "boss", email: "boss@example.org", name: "Boss", roles: ["administrator"] });
    await signInAs({ sub: "boss", email: "boss@example.org" });
  });

  it("are found by a target address in the town", async () => {
    await saveMunicipalityNote(null, form({ name: "Sampletown", state: "ma", text: "Channel 3" }));
    await saveMunicipalityNote(null, form({ name: "sampletown", state: "MA", text: "Gate code at the desk" }));
    expect(await db.municipality.count()).toBe(1);
    expect(await lookUpTown("1 Elm St, Sampletown, MA 01234, USA")).toMatchObject({
      name: "Sampletown",
      state: "MA",
      notes: [{ text: "Channel 3", by: "Boss" }, { text: "Gate code at the desk" }],
    });
    expect(await lookUpTown("1 Elm St, Sampletown, NH")).toBeNull();
  });

  it("can be edited, and a town can be saved, renamed and deleted", async () => {
    const save = (f: Record<string, string>) => saveMunicipality(null, form(f));
    expect(await save({ name: "Sampletown", state: "MA", note: "First", localEmsDispatchPhone: "5555550100" })).toEqual({ ok: true });
    const town = await db.municipality.findFirstOrThrow({ include: { notes: true } });
    expect(town).toMatchObject({ localEmsDispatchPhone: "(555) 555-0100", notes: [{ text: "First" }] });
    await saveMunicipalityNote(null, form({ id: town.notes[0].id, text: "Changed" }));
    expect(await db.municipalityNote.findFirstOrThrow()).toMatchObject({ text: "Changed" });

    await save({ name: "Otherville", state: "MA" });
    expect(await save({ name: "TOWN OF SAMPLETOWN", state: "ma" })).toMatchObject({ ok: false });
    expect(await save({ id: town.id, name: "Otherville", state: "MA" })).toMatchObject({ ok: false });
    expect(await save({ id: town.id, name: "Sample Town", state: "MA" })).toEqual({ ok: true });
    expect((await lookUpTown("Sample Town, MA"))?.notes).toHaveLength(1);

    expect(await deleteMunicipality(town.id)).toEqual({ ok: true });
    expect(await db.municipalityNote.count()).toBe(0);
  });

  it("refuses a missing note or a state that isn't one", async () => {
    expect(await saveMunicipalityNote(null, form({ name: "A", state: "MA", text: "  " }))).toMatchObject({ ok: false });
    expect(await saveMunicipalityNote(null, form({ name: "A", state: "Mass", text: "x" }))).toMatchObject({ ok: false });
    expect(await db.municipality.count()).toBe(0);
  });

  it("need their own permission to change, and only mission access to read", async () => {
    await saveMunicipalityNote(null, form({ name: "Sampletown", state: "MA", text: "Channel 3" }));
    const { id } = await db.municipality.findFirstOrThrow();
    // Team Member can edit missions and the roster, but not these.
    await createUser({ sub: "member", email: "member@example.org", roles: ["team-member"] });
    await signInAs({ sub: "member", email: "member@example.org" });
    expect(await saveMunicipalityNote(null, form({ name: "Sampletown", state: "MA", text: "x" }))).toMatchObject({ ok: false });
    expect(await saveMunicipality(null, form({ id, name: "X", state: "MA" }))).toMatchObject({ ok: false });
    expect(await deleteMunicipality(id)).toMatchObject({ ok: false });
    expect(await db.municipalityNote.count()).toBe(1);
    expect(await lookUpTown("Sampletown, MA")).toMatchObject({ notes: [{ text: "Channel 3" }] });
  });

  it("fill a mission's Local EMS on request", async () => {
    await saveMunicipality(
      null,
      form({ name: "Sampletown", state: "MA", localEmsName: "Sampletown EMS", localEmsDispatchPhone: "5555550100" }),
    );
    await db.mission.create({
      data: {
        id: "m",
        name: "M",
        localEmsPocName: "Lt. Other",
        locations: { create: { kind: "TARGET", address: "1 Elm St, Sampletown, MA 01234, USA", lat: 42, lng: -71 } },
      },
    });
    expect(await fillTownEms("m")).toEqual({ ok: true });
    expect(await db.mission.findUniqueOrThrow({ where: { id: "m" } })).toMatchObject({
      localEmsName: "Sampletown EMS",
      localEmsDispatchPhone: "(555) 555-0100",
      localEmsPocName: "Lt. Other",
      localEmsPocPhone: "",
    });
  });
});

describe("saving a mission's EMS agency for its town", () => {
  const SAMPLETOWN = "1 Elm St, Sampletown, MA 01234, USA";
  const OTHERVILLE = "2 Oak St, Otherville, MA 01235, USA";
  beforeEach(async () => {
    await resetDatabase();
    await createUser({ sub: "boss", email: "boss@example.org", roles: ["administrator"] });
    await createUser({ sub: "member", email: "member@example.org", roles: ["team-member"] });
    await signInAs({ sub: "member", email: "member@example.org" });
  });
  const mission = (id: string, address?: string, data = {}) =>
    db.mission.create({
      data: {
        id,
        name: id,
        ...data,
        locations: address ? { create: { id: `${id}-t`, kind: "TARGET", address, lat: 42, lng: -71 } } : undefined,
      },
    });
  const target = (missionId: string, address: string, id = "") =>
    saveLocation(null, form({ missionId, id, kind: "TARGET", address, manualLat: "42", manualLng: "-71" }));
  const enter = (missionId: string, fields: Record<string, string>) => saveLocalEms(null, form({ missionId, ...fields }));
  const saved = async () =>
    (await db.municipality.findMany({ orderBy: { name: "asc" } })).map((t) => [t.name, t.localEmsName, t.localEmsDispatchPhone]);

  it("happens from the Local EMS form and the checklist, for anyone who edits missions", async () => {
    await mission("a", SAMPLETOWN);
    await enter("a", { localEmsName: "Sampletown EMS", localEmsPocName: "Chief Sample", localEmsPocPhone: "5555550111" });
    expect(await saved()).toEqual([["Sampletown", "Sampletown EMS", ""]]);
    await savePlanFields("a", { localEmsDispatchPhone: "5555550100" });
    expect(await saved()).toEqual([["Sampletown", "Sampletown EMS", "(555) 555-0100"]]);
    // The contact is still the mission's.
    expect(await db.mission.findUniqueOrThrow({ where: { id: "a" } })).toMatchObject({ localEmsPocName: "Chief Sample" });
  });

  it("replaces a saved agency only with the municipality permission", async () => {
    await mission("a", SAMPLETOWN);
    await enter("a", { localEmsName: "Sampletown EMS", localEmsDispatchPhone: "5555550100" });
    await mission("b", SAMPLETOWN);
    await enter("b", { localEmsName: "Mutual Aid EMS" });
    expect(await saved()).toEqual([["Sampletown", "Sampletown EMS", "(555) 555-0100"]]);

    await signInAs({ sub: "boss", email: "boss@example.org" });
    // Saving something else on that mission isn't entering an agency.
    await enter("b", { localEmsName: "Mutual Aid EMS", stagingName: "" });
    expect((await saved())[0][1]).toBe("Sampletown EMS");
    await enter("b", { localEmsName: "New EMS" });
    expect(await saved()).toEqual([["Sampletown", "New EMS", ""]]);
    await enter("b", { localEmsName: "" });
    expect((await saved())[0][1]).toBe("New EMS");
  });

  it("waits for the target when the agency comes first", async () => {
    await mission("a");
    await enter("a", { localEmsName: "Sampletown EMS" });
    expect(await saved()).toEqual([]);
    expect(await target("a", SAMPLETOWN)).toEqual({ ok: true });
    expect(await saved()).toEqual([["Sampletown", "Sampletown EMS", ""]]);
  });

  it("doesn't give one town's agency to the next when the target moves", async () => {
    await mission("a", SAMPLETOWN, { localEmsName: "Sampletown EMS" });
    await target("a", OTHERVILLE, "a-t");
    expect(await saved()).toEqual([]);

    await mission("b", SAMPLETOWN);
    await enter("b", { localEmsName: "Sampletown EMS" });
    await db.missionLocation.deleteMany({ where: { missionId: "b" } });
    await target("b", OTHERVILLE);
    await enter("b", { localEmsName: "Sampletown EMS" });
    expect(await saved()).toEqual([["Sampletown", "Sampletown EMS", ""]]);
  });
});
