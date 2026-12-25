import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveAccessRequest,
  deleteRole,
  rejectAccessRequest,
  saveRole,
  setUserRoles,
} from "@/app/(app)/admin/actions";
import { deletePersonnel, savePersonnel, setPersonnelActive } from "@/app/(app)/personnel/actions";
import { db } from "@/lib/db";
import { onPrimaryDomain } from "@/lib/userman/config";
import { enableUserman, push, usermanClient } from "./helpers/api";
import { createUser, resetDatabase, roleSlugs, signInAs } from "./helpers/data";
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

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const roleId = async (slug: string) => (await db.role.findUniqueOrThrow({ where: { slug } })).id;

async function managedPerson() {
  await usermanClient(realm).put("s1", push("s1"));
  const user = await db.user.findUniqueOrThrow({ where: { sub: "s1" }, include: { personnel: true } });
  return { user, entry: user.personnel! };
}

const EDIT = {
  name: "Hacked",
  phone: "5555550199",
  email: "hacked@example.org",
  callsign: "MED-9",
  title: "Lead",
  agency: "County",
};

describe("a managed user", () => {
  it("can't have roles changed here", async () => {
    const { user } = await managedPerson();
    expect(await setUserRoles(user.id, [await roleId("administrator")])).toMatchObject({ ok: false });
    expect(await roleSlugs(user.id)).toEqual(["team-member"]);
  });

  it("keeps Userman's name and contact details, but takes callsign, title and agency", async () => {
    const { entry } = await managedPerson();
    expect(await savePersonnel(null, form({ id: entry.id, ...EDIT }))).toEqual({ ok: true });
    expect(await db.personnel.findUniqueOrThrow({ where: { id: entry.id } })).toEqual({
      ...entry,
      callsign: "MED-9",
      title: "Lead",
      agency: "County",
    });
  });

  it("can't have the roster entry deleted, or switched on or off", async () => {
    const { entry } = await managedPerson();
    expect(await deletePersonnel(entry.id)).toMatchObject({ ok: false });
    expect(await setPersonnelActive(entry.id, false)).toMatchObject({ ok: false });
    expect(await db.personnel.findUniqueOrThrow({ where: { id: entry.id } })).toEqual(entry);
  });

  it("isn't put on the roster by an entry with their address", async () => {
    await usermanClient(realm).put("s1", push("s1", { grants: [] }));
    await savePersonnel(null, form({ name: "Copy", email: "s1@example.org" }));
    expect(await db.personnel.findFirstOrThrow()).toMatchObject({ name: "Copy", userId: null });
  });

  it("is editable again once the integration is off", async () => {
    const { user, entry } = await managedPerson();
    vi.stubEnv("USERMAN_ENABLED", "");
    expect(await setUserRoles(user.id, [])).toEqual({ ok: true });
    expect(await setPersonnelActive(entry.id, false)).toEqual({ ok: true });
  });
});

describe("local users and outside contacts", () => {
  it("stay editable", async () => {
    const user = await createUser({ sub: "l", email: "l@example.org" });
    expect(await setUserRoles(user.id, [await roleId("observer")])).toEqual({ ok: true });
    expect(await roleSlugs(user.id)).toEqual(["observer"]);

    expect(await savePersonnel(null, form({ name: "Lee", email: "L@example.org" }))).toEqual({ ok: true });
    const entry = await db.personnel.findFirstOrThrow();
    expect(entry.userId).toBe(user.id);
    expect(await savePersonnel(null, form({ id: entry.id, ...EDIT }))).toEqual({ ok: true });
    expect(await db.personnel.findFirstOrThrow()).toMatchObject({ name: "Hacked", email: "hacked@example.org", userId: null });
    expect(await setPersonnelActive(entry.id, false)).toEqual({ ok: true });
    expect(await deletePersonnel(entry.id)).toEqual({ ok: true });
  });

  it("keep their link when the entry is saved with the same address", async () => {
    const user = await createUser({ sub: "l", email: "new@example.org" });
    const entry = await db.personnel.create({ data: { name: "Lee", email: "old@example.org", userId: user.id } });
    await savePersonnel(null, form({ id: entry.id, name: "Lee", email: "old@example.org", callsign: "X" }));
    expect(await db.personnel.findFirstOrThrow()).toMatchObject({ callsign: "X", userId: user.id });
  });
});

describe("access requests", () => {
  const ask = (data: { sub?: string; email?: string; issuer?: string } = {}) =>
    db.accessRequest.create({ data: { sub: "a", email: "a@example.org", name: "Sam Okafor", issuer: realm.issuer, ...data } });

  it("can be approved with roles, once", async () => {
    const request = await ask();
    expect(await approveAccessRequest(request.id, [await roleId("observer")])).toEqual({ ok: true });
    const user = await db.user.findUniqueOrThrow({ where: { sub: "a" } });
    expect(user).toMatchObject({ firstName: "Sam", lastName: "Okafor", email: "a@example.org", managedByUserman: false });
    expect(await roleSlugs(user.id)).toEqual(["observer"]);
    expect(await approveAccessRequest(request.id, [])).toMatchObject({ ok: false });
    expect(await db.auditEvent.findFirstOrThrow()).toMatchObject({ action: "access-request.approve", targetId: request.id });
  });

  it("are never linked to an existing user by address", async () => {
    await createUser({ email: "a@example.org" });
    expect(await approveAccessRequest((await ask()).id, [])).toMatchObject({ ok: false });
    expect(await db.user.count({ where: { sub: "a" } })).toBe(0);
  });

  it("can't be approved when they came from another realm", async () => {
    const request = await ask({ issuer: "https://old.example.test/realms/x" });
    expect(await approveAccessRequest(request.id, [])).toMatchObject({ ok: false });
  });

  it("can be rejected", async () => {
    const request = await ask();
    expect(await rejectAccessRequest(request.id)).toEqual({ ok: true });
    expect(await db.accessRequest.findFirstOrThrow()).toMatchObject({ status: "REJECTED" });
    expect(await db.user.count({ where: { sub: "a" } })).toBe(0);
  });

  it("need the admin.users permission", async () => {
    await createUser({ sub: "o", email: "o@example.org", roles: ["observer"] });
    await signInAs({ sub: "o", email: "o@example.org" });
    const request = await ask();
    expect(await approveAccessRequest(request.id, [])).toMatchObject({ ok: false });
    expect(await rejectAccessRequest(request.id)).toMatchObject({ ok: false });
  });

  it("know the primary domain", () => {
    vi.stubEnv("USERMAN_PRIMARY_DOMAIN", "Example.org");
    expect(onPrimaryDomain("a@EXAMPLE.org")).toBe(true);
    expect(onPrimaryDomain("a@sub.example.org")).toBe(false);
    expect(onPrimaryDomain("a@notexample.org")).toBe(false);
    vi.stubEnv("USERMAN_PRIMARY_DOMAIN", "");
    expect(onPrimaryDomain("a@example.org")).toBe(false);
  });
});

describe("roles", () => {
  it("get a slug that survives a rename, numbered when taken", async () => {
    expect(await saveRole(null, form({ description: "", name: "K9 Handler" }))).toEqual({ ok: true });
    expect(await saveRole(null, form({ description: "", name: "K9-Handler" }))).toEqual({ ok: true });
    const first = await db.role.findUniqueOrThrow({ where: { name: "K9 Handler" } });
    expect(first.slug).toBe("k9-handler");
    expect((await db.role.findUniqueOrThrow({ where: { name: "K9-Handler" } })).slug).toBe("k9-handler-2");
    await saveRole(null, form({ description: "", id: first.id, name: "Dog Team" }));
    expect(await db.role.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ name: "Dog Team", slug: "k9-handler" });
  });

  it("need a confirmation to delete, only while the integration is on", async () => {
    await saveRole(null, form({ description: "", name: "One" }));
    await saveRole(null, form({ description: "", name: "Two" }));
    expect(await deleteRole(await roleId("one"))).toMatchObject({ ok: false, error: expect.stringContaining("Userman") });
    expect(await deleteRole(await roleId("one"), true)).toEqual({ ok: true });
    vi.stubEnv("USERMAN_ENABLED", "");
    expect(await deleteRole(await roleId("two"))).toEqual({ ok: true });
  });
});
