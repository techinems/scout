import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mergePersonnel } from "@/app/(app)/personnel/actions";
import { db } from "@/lib/db";
import { enableUserman, push, usermanClient, VERSION } from "./helpers/api";
import { createUser, resetDatabase, signInAs } from "./helpers/data";
import { FakeRealm } from "./helpers/keycloak";

let realm: FakeRealm;
beforeAll(async () => {
  realm = await FakeRealm.start();
});
afterAll(() => realm.stop());
beforeEach(async () => {
  enableUserman(realm);
  await resetDatabase();
  await createUser({ sub: "boss", email: "boss@example.org", roles: ["administrator"] });
  await signInAs({ sub: "boss", email: "boss@example.org" });
});

/** Somebody Userman added, whose older entry has another address and the history. */
async function duplicate() {
  await usermanClient(realm).put("s1", push("s1"));
  const user = await db.user.findUniqueOrThrow({ where: { sub: "s1" }, include: { personnel: true } });
  const old = await db.personnel.create({
    data: { name: "J Reyes", email: "old@example.net", phone: "(508) 555-0199", callsign: "MED-3", title: "Paramedic", agency: "EMS" },
  });
  const keep = await db.personnel.update({ where: { id: user.personnel!.id }, data: { title: "Lead" } });
  await db.mission.create({
    data: {
      id: "both",
      name: "Both",
      crews: { create: { id: "crew", name: "Alpha" } },
      medicalDirectors: { create: [{ personnelId: keep.id }, { personnelId: old.id }] },
    },
  });
  await db.missionAssignment.createMany({
    data: [
      { missionId: "both", personnelId: keep.id, role: "Medic" },
      { missionId: "both", personnelId: old.id, role: "Driver", crewId: "crew" },
    ],
  });
  await db.mission.create({
    data: {
      id: "past",
      name: "Past",
      assignments: { create: { personnelId: old.id, role: "Medic" } },
      medicalDirectors: { create: { personnelId: old.id } },
    },
  });
  return { user, keep, old };
}

describe("merging roster entries", () => {
  it("moves the history to the managed entry, fills its gaps and deletes the other", async () => {
    const { user, keep, old } = await duplicate();
    expect(await mergePersonnel(old.id, keep.id)).toEqual({ ok: true });

    // Title was set; name, phone and email are Userman's.
    const merged = { ...keep, callsign: "MED-3", agency: "EMS" };
    expect(await db.personnel.findMany()).toEqual([merged]);
    expect(merged).toMatchObject({ userId: user.id, title: "Lead", email: "s1@example.org" });
    expect(await db.missionAssignment.findMany({ orderBy: { missionId: "asc" } })).toMatchObject([
      { missionId: "both", personnelId: keep.id, role: "Medic", crewId: "crew" },
      { missionId: "past", personnelId: keep.id, role: "Medic" },
    ]);
    expect(await db.missionMedicalDirector.findMany({ orderBy: { missionId: "asc" } })).toMatchObject([
      { missionId: "both", personnelId: keep.id },
      { missionId: "past", personnelId: keep.id },
    ]);
    const boss = await db.user.findUniqueOrThrow({ where: { sub: "boss" } });
    expect(await db.auditEvent.findFirstOrThrow({ where: { action: "personnel.merge" } })).toMatchObject({
      actor: boss.id,
      targetId: keep.id,
      details: { deleted: { id: old.id, email: "old@example.net" }, directed: expect.arrayContaining(["both", "past"]) },
    });

    // The next push finds one entry and leaves the merge alone.
    await usermanClient(realm).put("s1", push("s1", { source: { version: VERSION + 1 } }));
    expect(await db.personnel.findMany()).toEqual([merged]);
  });

  it("doesn't put a managed person back on the roster", async () => {
    const { keep, old } = await duplicate();
    await usermanClient(realm).put("s1", push("s1", { grants: [], source: { version: VERSION + 1 } }));
    expect(await mergePersonnel(old.id, keep.id)).toEqual({ ok: true });
    expect(await db.personnel.findFirstOrThrow()).toMatchObject({ id: keep.id, isActive: false });
  });

  it("works without Userman, where contact details fill in too", async () => {
    vi.stubEnv("USERMAN_ENABLED", "");
    const keep = await db.personnel.create({ data: { name: "Lee", isActive: false } });
    const drop = await db.personnel.create({ data: { name: "Lee K", email: "lee@example.org", phone: "(508) 555-0100" } });
    expect(await mergePersonnel(drop.id, keep.id)).toEqual({ ok: true });
    expect(await db.personnel.findMany()).toMatchObject([
      { id: keep.id, name: "Lee", email: "lee@example.org", phone: "(508) 555-0100", isActive: true },
    ]);
  });

  it("refuses to delete an entry with a login, the entry itself, or one that's gone", async () => {
    const { keep, old } = await duplicate();
    const before = await db.personnel.findMany({ orderBy: { id: "asc" } });
    expect(await mergePersonnel(keep.id, old.id)).toMatchObject({ ok: false, error: expect.stringContaining("login account") });
    expect(await mergePersonnel(old.id, old.id)).toMatchObject({ ok: false });
    expect(await mergePersonnel(old.id, "gone")).toMatchObject({ ok: false });
    expect(await mergePersonnel("gone", keep.id)).toMatchObject({ ok: false });
    expect(await db.personnel.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(await db.missionAssignment.count()).toBe(3);
  });

  it("needs permission to edit personnel", async () => {
    const { keep, old } = await duplicate();
    await createUser({ sub: "viewer", email: "viewer@example.org", roles: ["observer"] });
    await signInAs({ sub: "viewer", email: "viewer@example.org" });
    expect(await mergePersonnel(old.id, keep.id)).toMatchObject({ ok: false });
    expect(await db.personnel.count()).toBe(2);
  });

  it("never loses an assignment made while it runs", async () => {
    const { keep, old } = await duplicate();
    await db.mission.create({ data: { id: "new", name: "New" } });
    const [merged, assigned] = await Promise.allSettled([
      mergePersonnel(old.id, keep.id),
      db.missionAssignment.create({ data: { missionId: "new", personnelId: old.id } }),
    ]);
    expect(merged).toEqual({ status: "fulfilled", value: { ok: true } });
    // Either it got in first and moved, or it was refused; never silently gone.
    const moved = await db.missionAssignment.count({ where: { missionId: "new", personnelId: keep.id } });
    expect(moved).toBe(assigned.status === "fulfilled" ? 1 : 0);
  });
});
