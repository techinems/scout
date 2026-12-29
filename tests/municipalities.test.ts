import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteMunicipality,
  lookUpTown,
  saveMunicipality,
  saveMunicipalityNote,
} from "@/app/(app)/municipalities/actions";
import { fillTownEms } from "@/app/(app)/missions/actions";
import { db } from "@/lib/db";
import { emsToFill, townKey, townOf } from "@/lib/municipality";
import { createUser, resetDatabase, signInAs } from "./helpers/data";

const EMS = { localEmsName: "", localEmsDispatchPhone: "", localEmsPocName: "", localEmsPocPhone: "" };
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

describe("filling Local EMS from a town", () => {
  const town = {
    localEmsName: "Sampletown EMS",
    localEmsDispatchPhone: "(555) 555-0100",
    localEmsPocName: "Chief Sample",
    localEmsPocPhone: "(555) 555-0101",
  };
  it("fills what is empty and changes nothing else", () => {
    expect(emsToFill(EMS, town)).toEqual(town);
    expect(emsToFill(town, town)).toEqual({});
    expect(emsToFill({ ...EMS, localEmsName: "sampletown ems" }, town)).toEqual({
      localEmsDispatchPhone: "(555) 555-0100",
      localEmsPocName: "Chief Sample",
      localEmsPocPhone: "(555) 555-0101",
    });
  });
  it("never pairs one party's name with another's number", () => {
    expect(emsToFill({ ...EMS, localEmsName: "Other EMS", localEmsPocName: "Lt. Other" }, town)).toEqual({});
    expect(emsToFill({ ...EMS, localEmsPocPhone: "(555) 555-0999" }, town)).toEqual({
      localEmsName: "Sampletown EMS",
      localEmsDispatchPhone: "(555) 555-0100",
    });
    expect(emsToFill({ ...EMS, localEmsPocName: "Lt. Other" }, { ...EMS, localEmsPocPhone: "(555) 555-0101" })).toEqual({});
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
