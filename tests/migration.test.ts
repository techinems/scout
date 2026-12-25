import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Client } from "pg";
import { afterEach, describe, expect, inject, it } from "vitest";
import { applyMigrations, createDatabase, dropDatabase, migrations, withClient } from "./helpers/postgres";

const run = promisify(execFile);
const THIS = "20261225120000_userman_provisioning";

const databases: string[] = [];
async function databaseBefore(migration: string): Promise<string> {
  const url = await createDatabase(inject("serverUrl"));
  databases.push(url);
  await applyMigrations(url, migrations().filter((m) => m < migration));
  return url;
}
afterEach(async () => {
  for (const url of databases.splice(0)) await dropDatabase(inject("serverUrl"), url);
});

/** One of the repo's scripts, against a database of ours. */
const script = (file: string, databaseUrl: string) =>
  run("node_modules/.bin/tsx", [file], { env: { ...process.env, DATABASE_URL: databaseUrl, SEED_DEMO_DATA: "false" } });

async function oldData(c: Client) {
  await c.query(`
    INSERT INTO "User" (id, sub, email, name) VALUES
      ('u1', 'sub-1', 'one@example.org', 'Person One'), ('u2', NULL, 'two@example.org', 'Person Two');
    INSERT INTO "Role" (id, name, "isSystem") VALUES
      ('r0', 'Team-Member', false), ('r1', 'Administrator', true), ('r2', 'Team Member', true),
      ('r3', 'K9 / Handler!', false), ('r4', '???', false), ('r5', 'Observer', true);
    INSERT INTO "RolePermission" ("roleId", permission) VALUES ('r3', 'mission.view');
    INSERT INTO "UserRole" ("userId", "roleId") VALUES ('u1', 'r1'), ('u1', 'r3');
    INSERT INTO "Personnel" (id, name, callsign, email, "userId") VALUES ('p1', 'Person One', 'MED-1', 'one@example.org', 'u1');
    INSERT INTO "Mission" (id, name, "createdById", "updatedAt") VALUES ('m1', 'M', 'u1', now());
    INSERT INTO "MissionAssignment" (id, "missionId", "personnelId") VALUES ('a1', 'm1', 'p1');`);
}

describe("the migration", () => {
  it("keeps existing data and gives every role a slug", async () => {
    const url = await databaseBefore(THIS);
    await withClient(url, async (c) => {
      await oldData(c);
      const tables = ["User", "Role", "RolePermission", "UserRole", "Personnel", "Mission", "MissionAssignment"];
      const dump = async () => {
        const rows: Record<string, unknown[]> = {};
        for (const t of tables) rows[t] = (await c.query(`SELECT * FROM "${t}" ORDER BY 1, 2`)).rows;
        return rows;
      };
      const before = await dump();
      await applyMigrations(url, [THIS]);
      expect(await dump()).toMatchObject(before);

      const { rows: roles } = await c.query(`SELECT id, slug FROM "Role" ORDER BY id`);
      expect(Object.fromEntries(roles.map((r) => [r.id, r.slug]))).toEqual({
        r0: "team-member-2",
        r1: "administrator",
        r2: "team-member",
        r3: "k9-handler",
        r4: "role",
        r5: "observer",
      });
      const { rows: users } = await c.query(`SELECT "isActive", "managedByUserman", "usermanVersion" FROM "User"`);
      expect(users).toEqual(Array(2).fill({ isActive: true, managedByUserman: false, usermanVersion: null }));
    });
  });

  it("is followed by a seed that can run on every boot", async () => {
    const url = await databaseBefore(THIS);
    await withClient(url, async (c) => {
      await oldData(c);
      await applyMigrations(url, [THIS]);
      await c.query(`UPDATE "Role" SET name = 'Crew' WHERE id = 'r2'`);
      const roles = async () => (await c.query(`SELECT id, name, slug, "isSystem" FROM "Role" ORDER BY id`)).rows;
      const before = await roles();
      await script("prisma/seed.ts", url);
      await script("prisma/seed.ts", url);
      expect(await roles()).toEqual(before);
    });
  });

  it("is followed by a seed that fills an empty database", async () => {
    const url = await databaseBefore("9");
    await script("prisma/seed.ts", url);
    await withClient(url, async (c) => {
      const { rows } = await c.query(`SELECT slug FROM "Role" ORDER BY slug`);
      expect(rows.map((r) => r.slug)).toEqual(["administrator", "observer", "team-member"]);
    });
  });
});

describe("the pre-connection report", () => {
  it("lists what needs fixing", async () => {
    const url = await databaseBefore("9");
    await withClient(url, (c) =>
      c.query(`
        INSERT INTO "User" (id, sub, email, name) VALUES
          ('dev', NULL, 'dev@scout.local', 'Dev User'),
          ('nosub', NULL, 'nosub@example.org', 'No Sub'),
          ('u1', 's1', 'jordan.reyes@example.org', 'Jordan Reyes'),
          ('u2', 's2', 'linked@example.org', 'Linked Person');
        INSERT INTO "Personnel" (id, name, email, "userId") VALUES
          ('p1', 'Reyes, Jordan (EMT-P)', 'jreyes@personal.example', NULL),
          ('p2', 'Linked Person', 'other@example.org', 'u2'),
          ('p3', 'Outside Doctor', 'twice@example.org', NULL),
          ('p4', 'Outside Doctor Again', 'Twice@example.org', NULL);`),
    );
    const { stdout } = await script("scripts/userman-report.ts", url);
    expect(stdout).toContain("Users without a Keycloak id: 1");
    expect(stdout).toContain("No Sub <nosub@example.org>");
    expect(stdout).toContain("Roster entries with no linked user: 3");
    expect(stdout).toMatch(/different addresses: 1\n.*\n {2}- user Jordan Reyes .*\n {4}roster Reyes, Jordan .*\n {4}same name/);
    expect(stdout).toContain("Addresses on more than one unlinked roster entry: 1");
    expect(stdout).not.toContain("dev@scout.local");
    expect(stdout).not.toContain("Linked Person");
  });
});
