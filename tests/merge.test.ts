import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { enableUserman, push, usermanClient, VERSION } from "./helpers/api";
import { addDevice, createUser, resetDatabase, roleSlugs, signInAs } from "./helpers/data";
import { FakeRealm } from "./helpers/keycloak";

let realm: FakeRealm;
let api: ReturnType<typeof usermanClient>;
beforeAll(async () => {
  realm = await FakeRealm.start();
  api = usermanClient(realm);
});
afterAll(() => realm.stop());
beforeEach(async () => {
  enableUserman(realm);
  await resetDatabase();
});

/**
 * Two users with a roster entry and a history each. They share the mission
 * "both", where each knows something the other doesn't, and both direct it.
 */
async function twoPeople(subs: { keep: string | null; drop: string | null } = { keep: "keep", drop: "drop" }) {
  const keep = await createUser({ sub: subs.keep, email: "keep@example.org", name: "Jordan Reyes", roles: ["observer"] });
  const drop = await createUser({ sub: subs.drop, email: "drop@example.org", name: "J Reyes", roles: ["observer", "team-member"] });
  const keepEntry = await db.personnel.create({ data: { name: "Jordan Reyes", email: "keep@example.org", userId: keep.id, title: "Medic" } });
  const dropEntry = await db.personnel.create({
    data: { name: "J Reyes", email: "drop@example.org", userId: drop.id, title: "Old title", callsign: "MED-3", phone: "(508) 555-0100" },
  });
  await db.mission.create({
    data: {
      id: "both",
      name: "Both",
      crews: { create: { id: "crew", name: "Alpha" } },
      medicalDirectors: { create: [{ personnelId: keepEntry.id }, { personnelId: dropEntry.id }] },
    },
  });
  await db.missionAssignment.createMany({
    data: [
      { missionId: "both", personnelId: keepEntry.id, role: "Lead" },
      { missionId: "both", personnelId: dropEntry.id, role: "Medic", crewId: "crew" },
    ],
  });
  await db.mission.create({
    data: {
      id: "theirs",
      name: "Theirs",
      createdById: drop.id,
      assignments: { create: { personnelId: dropEntry.id } },
      medicalDirectors: { create: { personnelId: dropEntry.id } },
      notes: { create: { content: "x", params: {}, generatedById: drop.id } },
    },
  });
  await db.municipality.create({
    data: { name: "A", state: "MA", key: "a|MA", notes: { create: { text: "x", createdById: drop.id } } },
  });
  const status = await db.crewStatusType.create({ data: { name: "Staged", shortCode: "STG" } });
  await db.crewStatusEvent.create({
    data: { missionId: "both", crewId: "crew", statusTypeId: status.id, createdById: drop.id },
  });
  await addDevice(drop.id);
  return { keep, drop, keepEntry, dropEntry };
}

async function expectMerged({ keep, drop, keepEntry, dropEntry }: Awaited<ReturnType<typeof twoPeople>>) {
  const survivor = await db.user.findUniqueOrThrow({
    where: { id: keep.id },
    include: { missionsMade: true, municipalityNotes: true, notesGenerated: true, statusEvents: true, pushSubscriptions: true, personnel: true },
  });
  expect(survivor.missionsMade).toHaveLength(1);
  expect(survivor.municipalityNotes).toHaveLength(1);
  expect(survivor.notesGenerated).toHaveLength(1);
  expect(survivor.statusEvents).toHaveLength(1);
  expect(survivor.pushSubscriptions).toHaveLength(1);
  expect(survivor.personnel).toMatchObject({
    id: keepEntry.id,
    title: "Medic",
    callsign: "MED-3",
    phone: "(508) 555-0100",
    isActive: true,
  });
  expect(await roleSlugs(keep.id)).toEqual(["observer", "team-member"]);

  const assignments = await db.missionAssignment.findMany({ orderBy: { missionId: "asc" } });
  expect(assignments).toMatchObject([
    { missionId: "both", personnelId: keepEntry.id, role: "Lead", crewId: "crew" },
    { missionId: "theirs", personnelId: keepEntry.id },
  ]);
  const directions = await db.missionMedicalDirector.findMany({ orderBy: { missionId: "asc" } });
  expect(directions).toMatchObject([
    { missionId: "both", personnelId: keepEntry.id },
    { missionId: "theirs", personnelId: keepEntry.id },
  ]);

  expect(await db.user.findUniqueOrThrow({ where: { id: drop.id } })).toMatchObject({
    sub: null,
    email: null,
    isActive: false,
    mergedIntoId: keep.id,
  });
  expect(await db.personnel.findUniqueOrThrow({ where: { id: dropEntry.id } })).toMatchObject({
    userId: null,
    isActive: false,
    email: "",
  });
}

describe("rekey", () => {
  it("moves a user to a new sub, and the old session ends", async () => {
    await api.put("old", push("old"));
    const { id } = await db.user.findUniqueOrThrow({ where: { sub: "old" } });
    await signInAs({ sub: "old", email: "old@example.org" });
    expect(await api.rekey("old", "new")).toEqual({ status: 200, body: { id, merged: false } });
    expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ sub: "new", managedByUserman: true });
    expect(await getCurrentUser()).toBeNull();
    await signInAs({ sub: "new", email: "old@example.org" });
    expect((await getCurrentUser())?.id).toBe(id);
  });

  it("merges into whoever has the new sub, both with roster entries", async () => {
    const people = await twoPeople();
    expect((await api.rekey("drop", "keep")).body).toEqual({ id: people.keep.id, merged: true });
    await expectMerged(people);
  });

  it("answers 404 for an unknown sub", async () => {
    expect((await api.rekey("nobody", "new")).status).toBe(404);
  });

  it("keeps the newest version of the pair, so an old push stays stale", async () => {
    await api.put("old", push("old", { source: { version: VERSION + 9 } }));
    await createUser({ sub: "new", email: "new@example.org" });
    const { body } = await api.rekey("old", "new");
    expect(await db.user.findUniqueOrThrow({ where: { sub: "new" } })).toMatchObject({
      managedByUserman: true,
      usermanVersion: BigInt(VERSION + 9),
    });
    const stale = await api.put("new", push("new", { source: { version: VERSION } }));
    expect(stale.body).toMatchObject({ applied: false, id: body.id });
  });
});

describe("merge", () => {
  it("folds in the user named by sub, both with roster entries, once", async () => {
    const people = await twoPeople();
    expect((await api.merge("keep", { sub: "drop" })).body).toEqual({ merged: true, absorbedId: people.drop.id });
    await expectMerged(people);
    const repeat = await api.merge("keep", { sub: "drop", knownId: people.drop.id, email: "drop@example.org" });
    expect(repeat).toEqual({ status: 200, body: { merged: false, absorbedId: people.drop.id } });
    await expectMerged(people);
  });

  it.each(["knownId", "email"])("folds in a user without a sub named by %s", async (field) => {
    const people = await twoPeople({ keep: "keep", drop: null });
    const absorbed = { knownId: people.drop.id, email: "DROP@example.org" }[field]!;
    expect((await api.merge("keep", { [field]: absorbed })).body).toMatchObject({ merged: true });
    await expectMerged(people);
  });

  it("moves the only roster entry", async () => {
    await createUser({ sub: "keep", email: "keep@example.org" });
    const drop = await createUser({ sub: "drop", email: "drop@example.org" });
    const entry = await db.personnel.create({ data: { name: "X", userId: drop.id } });
    await api.merge("keep", { sub: "drop" });
    expect(await db.personnel.findUniqueOrThrow({ where: { id: entry.id }, include: { user: true } })).toMatchObject({
      isActive: true,
      user: { sub: "keep" },
    });
  });

  it("doesn't take a phone number, or nothing, as proof", async () => {
    await api.put("keep", push("keep"));
    await api.put("drop", push("drop"));
    for (const absorbed of [{ phone: "5085550100" }, {}, { sub: "nobody" }, { sub: "keep" }]) {
      expect(await api.merge("keep", absorbed)).toEqual({ status: 200, body: { merged: false, absorbedId: null } });
    }
  });

  it("refuses a match that signs in as somebody else", async () => {
    const { drop } = await twoPeople();
    for (const absorbed of [{ knownId: drop.id }, { email: "drop@example.org" }, { sub: "third", email: "drop@example.org" }]) {
      const res = await api.merge("keep", absorbed);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ existing_id: drop.id, existing_has_sub: true, existing_sub: "drop" });
    }
    expect(await db.user.count({ where: { mergedIntoId: { not: null } } })).toBe(0);
  });

  it("says NOT_FOUND when the survivor doesn't exist", async () => {
    const res = await api.merge("nobody", { sub: "drop" });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "NOT_FOUND", message: expect.any(String) });
  });

  it("doesn't let a deactivated survivor back in", async () => {
    const people = await twoPeople();
    await api.remove("keep");
    await api.merge("keep", { sub: "drop" });
    expect(await db.user.findUniqueOrThrow({ where: { id: people.keep.id }, include: { personnel: true } })).toMatchObject({
      isActive: false,
      personnel: { isActive: false },
    });
    expect(await roleSlugs(people.keep.id)).toEqual([]);
    expect(await db.pushSubscription.count()).toBe(0);
  });

  it("frees the address, and a push naming the absorbed id finds the survivor", async () => {
    const { keep, drop } = await twoPeople();
    await api.merge("keep", { sub: "drop" });
    expect((await api.put("x", push("x", { source: { knownId: drop.id } }))).body).toMatchObject({
      field: "knownId",
      existing_id: keep.id,
    });
    const profile = { firstName: "New", lastName: "Person", email: "drop@example.org" };
    expect((await api.put("fresh", push("fresh", { profile }))).status).toBe(200);
  });
});
