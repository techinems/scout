import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { missionUserIds, notifyUsers } from "@/lib/push";
import { enableUserman, push, usermanClient, VERSION } from "./helpers/api";
import { addDevice, createUser, resetDatabase, roleSlugs, signInAs } from "./helpers/data";
import { FakeRealm } from "./helpers/keycloak";

const sendNotification = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("web-push", () => ({ default: { setVapidDetails: () => {}, sendNotification } }));

let realm: FakeRealm;
let api: ReturnType<typeof usermanClient>;
beforeAll(async () => {
  realm = await FakeRealm.start();
  api = usermanClient(realm);
});
afterAll(() => realm.stop());
beforeEach(async () => {
  enableUserman(realm);
  sendNotification.mockClear();
  await resetDatabase();
});

const bySub = (sub: string) => db.user.findUniqueOrThrow({ where: { sub }, include: { personnel: true } });

describe("manifest and grants", () => {
  it("describes Scout", async () => {
    expect((await api.manifest()).body).toEqual({
      app: "scout",
      name: "Scout",
      contract: "1",
      auth: "keycloak-client-credentials",
      multiOrg: false,
    });
  });

  it("lists the roster grant and every role in the database", async () => {
    await db.role.create({ data: { name: "K9 Handler", slug: "k9-handler" } });
    const { body } = await api.grants();
    expect(body).toMatchObject({ app: "scout", requiredRealmRole: "scout-access" });
    expect(body.grants).toEqual([
      { key: "person", label: "On the roster", group: "Scout" },
      { key: "role:administrator", label: "Administrator", group: "Roles" },
      { key: "role:k9-handler", label: "K9 Handler", group: "Roles" },
      { key: "role:observer", label: "Observer", group: "Roles" },
      { key: "role:team-member", label: "Team Member", group: "Roles" },
    ]);
  });
});

describe("PUT creates", () => {
  it("a managed user with roles and a roster entry", async () => {
    const res = await api.put("s1", push("s1"));
    const user = await bySub("s1");
    expect(res).toEqual({
      status: 200,
      body: { applied: true, id: user.id, granted: ["person", "role:team-member"], revoked: [] },
    });
    expect(user).toMatchObject({
      name: "Jordan Reyes",
      firstName: "Jordan",
      lastName: "Reyes",
      email: "s1@example.org",
      managedByUserman: true,
      isActive: true,
      usermanVersion: BigInt(VERSION),
      personnel: { name: "Jordan Reyes", email: "s1@example.org", phone: "(508) 555-0100", isActive: true },
    });
    expect(await roleSlugs(user.id)).toEqual(["team-member"]);
    expect((await api.get("s1")).body).toEqual({
      id: user.id,
      sub: "s1",
      active: true,
      profile: { firstName: "Jordan", lastName: "Reyes", email: "s1@example.org", phone: "5085550100", badgeNumber: null },
      grants: ["person", "role:team-member"],
      managedByUserman: true,
      lastLoginAt: null,
    });
  });

  it("nobody without an email address", async () => {
    for (const profile of [{ firstName: "A", lastName: "B" }, { firstName: "A", lastName: "B", email: null }]) {
      expect((await api.put("s1", push("s1", { profile }))).status).toBe(422);
    }
    expect(await db.user.count()).toBe(0);
  });

  it("no roster entry without the person grant", async () => {
    await api.put("s1", push("s1", { grants: ["role:observer"] }));
    expect((await bySub("s1")).personnel).toBeNull();
  });

  it("nobody when the sub in the path and body differ, or the body is broken", async () => {
    expect((await api.put("s1", push("s2"))).status).toBe(400);
    expect((await api.put("s1", { sub: "s1" })).status).toBe(400);
    expect(await db.user.count()).toBe(0);
  });
});

describe("PUT updates", () => {
  it("leaves out what the push leaves out, and clears what it sends as null", async () => {
    await api.put("s1", push("s1", { profile: { firstName: "A", lastName: "B", email: "a@example.org", phone: "5085550100", badgeNumber: "77" } }));
    await api.put("s1", push("s1", { profile: { lastName: "Costa", badgeNumber: null }, source: { version: VERSION + 1 } }));
    expect(await bySub("s1")).toMatchObject({
      name: "A Costa",
      firstName: "A",
      lastName: "Costa",
      email: "a@example.org",
      phone: "5085550100",
      badgeNumber: null,
      personnel: { name: "A Costa", email: "a@example.org", phone: "(508) 555-0100" },
    });

    await api.put("s1", push("s1", { profile: { email: null, phone: null }, source: { version: VERSION + 2 } }));
    expect(await bySub("s1")).toMatchObject({
      name: "A Costa",
      email: null,
      phone: null,
      personnel: { email: "", phone: "" },
    });
  });

  it("sets the complete set of roles, several at a time", async () => {
    const grants = ["person", "role:team-member", "role:observer", "role:administrator"];
    await api.put("s1", push("s1", { grants }));
    const { id } = await bySub("s1");
    expect(await roleSlugs(id)).toEqual(["administrator", "observer", "team-member"]);

    const res = await api.put("s1", push("s1", { grants: ["person", "role:observer"], source: { version: VERSION + 1 } }));
    expect(res.body).toMatchObject({ granted: [], revoked: ["role:administrator", "role:team-member"] });
    expect(await roleSlugs(id)).toEqual(["observer"]);

    await api.put("s1", push("s1", { grants: [], source: { version: VERSION + 2 } }));
    expect(await roleSlugs(id)).toEqual([]);
  });

  it("ignores a push older than the last one", async () => {
    await api.put("s1", push("s1", { source: { version: VERSION + 5 } }));
    const before = await bySub("s1");
    const res = await api.put("s1", push("s1", { grants: [], active: false, source: { version: VERSION + 4 } }));
    expect(res).toEqual({ status: 200, body: { applied: false, id: before.id, granted: [], revoked: [] } });
    expect(await bySub("s1")).toEqual(before);
  });

  it("refuses unknown grants, naming them, and changes nothing", async () => {
    await api.put("s1", push("s1"));
    const before = await bySub("s1");
    const res = await api.put("s1", push("s1", {
      grants: ["role:observer", "role:gone", "org:x:person"],
      profile: { firstName: "Changed" },
      source: { version: VERSION + 1 },
    }));
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ message: expect.stringContaining("role:gone"), unknown: ["role:gone", "org:x:person"] });
    expect(await bySub("s1")).toEqual(before);
    expect(await roleSlugs(before.id)).toEqual(["team-member"]);
  });

  it("keeps role grants working after the role is renamed", async () => {
    await db.role.update({ where: { slug: "observer" }, data: { name: "Watcher" } });
    expect((await api.put("s1", push("s1", { grants: ["role:observer"] }))).status).toBe(200);
  });
});

describe("email conflicts", () => {
  it("refuses an address another identity has, whatever its case", async () => {
    const other = await createUser({ sub: "other", email: "taken@example.org" });
    const res = await api.put("s1", push("s1", { profile: { firstName: "A", lastName: "B", email: "TAKEN@example.org" } }));
    expect(res).toEqual({
      status: 409,
      body: {
        message: expect.any(String),
        existing_id: other.id,
        field: "email",
        existing_has_sub: true,
        existing_sub: "other",
      },
    });
    expect(await db.user.count()).toBe(1);
  });

  it("never links a user without a sub by its address", async () => {
    const other = await createUser({ email: "s1@example.org" });
    const res = await api.put("s1", push("s1"));
    expect(res.body).toMatchObject({ existing_id: other.id, existing_has_sub: false, existing_sub: null });
    expect(await db.user.findUniqueOrThrow({ where: { id: other.id } })).toEqual(other);
  });

  it("doesn't take an underscore for a wildcard", async () => {
    await createUser({ sub: "other", email: "axb@example.org" });
    expect((await api.put("s1", push("s1", { profile: { firstName: "A", email: "a_b@example.org" } }))).status).toBe(200);
  });

  it("leaves an existing user alone when the new address is taken", async () => {
    await api.put("s1", push("s1"));
    await createUser({ sub: "other", email: "taken@example.org" });
    const before = await bySub("s1");
    const res = await api.put("s1", push("s1", { profile: { email: "taken@example.org" }, source: { version: VERSION + 1 } }));
    expect(res.status).toBe(409);
    expect(await bySub("s1")).toEqual(before);
  });

  it("doesn't mind two people sharing a phone", async () => {
    expect((await api.put("s1", push("s1"))).status).toBe(200);
    expect((await api.put("s2", push("s2"))).status).toBe(200);
  });
});

describe("knownId", () => {
  it("adopts the user it names when that user has no sub", async () => {
    const row = await createUser({ email: "old@example.org", name: "Old Name", roles: ["observer"] });
    const res = await api.put("s1", push("s1", { source: { knownId: row.id } }));
    expect(res.body).toEqual({
      applied: true,
      id: row.id,
      granted: ["person", "role:team-member"],
      revoked: ["role:observer"],
    });
    expect(await bySub("s1")).toMatchObject({ id: row.id, email: "s1@example.org", managedByUserman: true });
  });

  it("refuses when that user has a different sub", async () => {
    const row = await createUser({ sub: "other", email: "other@example.org" });
    const res = await api.put("s1", push("s1", { source: { knownId: row.id } }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ field: "knownId", existing_id: row.id, existing_sub: "other" });
  });

  it("is ignored when it names nobody, or the dev user", async () => {
    expect((await api.put("s1", push("s1", { source: { knownId: "nobody" } }))).status).toBe(200);
    const dev = await createUser({ email: "dev@scout.local", roles: ["administrator"] });
    const res = await api.put("s2", push("s2", { source: { knownId: dev.id } }));
    expect(res.status).toBe(200);
    expect(res.body.id).not.toBe(dev.id);
  });
});

describe("simultaneous pushes for one person", () => {
  it("make one user and one roster entry, and the newest wins", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        api.put("s1", push("s1", {
          grants: i === 11 ? ["person", "role:observer"] : ["person", "role:team-member"],
          profile: { firstName: "Jordan", lastName: `V${i}`, email: "s1@example.org" },
          source: { version: VERSION + i },
        })),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await db.user.count()).toBe(1);
    expect(await db.personnel.count()).toBe(1);
    const user = await bySub("s1");
    expect(user).toMatchObject({ lastName: "V11", usermanVersion: BigInt(VERSION + 11) });
    expect(await roleSlugs(user.id)).toEqual(["observer"]);
  });
});

describe("the roster entry", () => {
  it("links the one unlinked entry with the address, and keeps Scout's fields", async () => {
    const entry = await db.personnel.create({
      data: { name: "J. Reyes", email: "S1@Example.org", callsign: "MED-3", title: "Paramedic", agency: "County", isActive: false },
    });
    await api.put("s1", push("s1"));
    expect(await db.personnel.findMany()).toEqual([
      expect.objectContaining({
        id: entry.id,
        name: "Jordan Reyes",
        email: "s1@example.org",
        isActive: true,
        callsign: "MED-3",
        title: "Paramedic",
        agency: "County",
      }),
    ]);

    await db.personnel.update({ where: { id: entry.id }, data: { callsign: "MED-9", title: "Lead" } });
    await api.put("s1", push("s1", { source: { version: VERSION + 1 } }));
    expect((await bySub("s1")).personnel).toMatchObject({ callsign: "MED-9", title: "Lead", agency: "County" });
  });

  it("creates one when two unlinked entries have the address", async () => {
    await db.personnel.createMany({ data: [{ name: "A", email: "s1@example.org" }, { name: "B", email: "s1@example.org" }] });
    await api.put("s1", push("s1"));
    expect(await db.personnel.count()).toBe(3);
    expect(await db.personnel.count({ where: { userId: null, name: { in: ["A", "B"] } } })).toBe(2);
  });

  it("uses the linked entry even when its address differs", async () => {
    const user = await createUser({ sub: "s1", email: "old@example.org" });
    const entry = await db.personnel.create({ data: { name: "X", email: "third@example.org", userId: user.id } });
    await db.personnel.create({ data: { name: "Y", email: "s1@example.org" } });
    await api.put("s1", push("s1"));
    expect((await bySub("s1")).personnel?.id).toBe(entry.id);
  });

  it("goes inactive with the person grant, keeping its missions", async () => {
    await api.put("s1", push("s1"));
    const entry = (await bySub("s1")).personnel!;
    await db.mission.create({ data: { name: "M", assignments: { create: { personnelId: entry.id } } } });
    const res = await api.put("s1", push("s1", { grants: ["role:team-member"], source: { version: VERSION + 1 } }));
    expect(res.body.revoked).toEqual(["person"]);
    expect((await bySub("s1")).personnel).toMatchObject({ id: entry.id, isActive: false });
    expect(await db.missionAssignment.count({ where: { personnelId: entry.id } })).toBe(1);

    const again = await api.put("s1", push("s1", { source: { version: VERSION + 2 } }));
    expect(again.body.granted).toEqual(["person"]);
    expect((await bySub("s1")).personnel).toMatchObject({ id: entry.id, isActive: true });
  });
});

describe.each([
  ["a push with active: false", () => api.put("s1", push("s1", { active: false, source: { version: VERSION + 1 } }))],
  ["DELETE", () => api.remove("s1")],
])("deactivation by %s", (_, deactivate) => {
  it("ends the session, the roles, the roster entry and the notifications", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "public");
    vi.stubEnv("VAPID_PRIVATE_KEY", "private");
    await api.put("s1", push("s1"));
    const user = await bySub("s1");
    await addDevice(user.id);
    await db.mission.create({ data: { id: "m1", name: "M", assignments: { create: { personnelId: user.personnel!.id } } } });
    await signInAs({ sub: "s1", email: "s1@example.org" });
    expect((await getCurrentUser())?.id).toBe(user.id);
    expect(await missionUserIds("m1")).toEqual([user.id]);

    expect((await deactivate()).status).toBe(200);

    expect(await getCurrentUser()).toBeNull();
    expect(await bySub("s1")).toMatchObject({ isActive: false, managedByUserman: true, personnel: { isActive: false } });
    expect(await roleSlugs(user.id)).toEqual([]);
    expect(await db.pushSubscription.count()).toBe(0);
    expect(await missionUserIds("m1")).toEqual([]);

    // Even with a device that somehow outlived it.
    await addDevice(user.id);
    await notifyUsers([user.id], { title: "t", body: "b", url: "/" });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("isn't undone by ADMIN_EMAILS", async () => {
    vi.stubEnv("ADMIN_EMAILS", "s1@example.org");
    await api.put("s1", push("s1"));
    await signInAs({ sub: "s1", email: "s1@example.org" });
    expect((await getCurrentUser())?.permissions.has("admin.users")).toBe(true);
    await deactivate();
    expect(await getCurrentUser()).toBeNull();
  });
});

it("doesn't notify an inactive user found through an unlinked entry's address", async () => {
  await createUser({ sub: "gone", email: "gone@example.org", isActive: false });
  const here = await createUser({ sub: "here", email: "here@example.org" });
  await db.mission.create({
    data: {
      id: "m1",
      name: "M",
      assignments: {
        create: [
          { personnel: { create: { name: "Gone", email: "gone@example.org" } } },
          { personnel: { create: { name: "Here", email: "here@example.org" } } },
        ],
      },
    },
  });
  expect(await missionUserIds("m1")).toEqual([here.id]);
});

describe("GET and DELETE /users/{sub}", () => {
  it("answer 404 for a sub nobody has", async () => {
    for (const res of [await api.get("nobody"), await api.remove("nobody")]) {
      expect(res.status).toBe(404);
      expect(res.body.message).toEqual(expect.any(String));
    }
  });
});

describe("GET /users", () => {
  it("pages through everyone but the dev user and merged ones", async () => {
    await createUser({ email: "dev@scout.local" });
    const survivor = await createUser({ sub: "s0", email: "s0@example.org", name: "Ana Maria Silva" });
    await db.user.create({ data: { name: "Merged", mergedIntoId: survivor.id, isActive: false } });
    await createUser({ sub: "s1", email: null });
    await createUser({ email: "nosub@example.org" });
    await createUser({ sub: "s2", email: "s2@example.org", isActive: false });

    const seen: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const { body } = await api.list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...(body.users as Record<string, unknown>[]));
      cursor = body.nextCursor as string | null;
      pages++;
    } while (cursor);
    expect(pages).toBe(2);
    expect(seen.map((u) => u.sub).sort()).toEqual([null, "s0", "s1", "s2"].sort());
    expect(seen.find((u) => u.sub === "s2")).toMatchObject({ active: false });
    expect(seen.find((u) => u.sub === "s0")).toMatchObject({
      managedByUserman: false,
      profile: { firstName: "Ana Maria", lastName: "Silva" },
    });
    expect((await api.list("?limit=200")).body.nextCursor).toBeNull();
  });
});

describe("the audit log", () => {
  it("records changes, not repeats", async () => {
    await api.put("s1", push("s1"));
    await api.put("s1", push("s1", { source: { version: VERSION + 1 } }));
    await api.put("s1", push("s1", { grants: [], source: { version: VERSION + 2 } }));
    await api.remove("s1");
    await api.remove("s1");
    const events = await db.auditEvent.findMany({ orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["user.create", "user.update", "user.deactivate"]);
  });
});
