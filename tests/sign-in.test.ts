import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approveAccessRequest } from "@/app/(app)/admin/actions";
import { GET as callback } from "@/app/api/auth/callback/route";
import LoginPage from "@/app/login/page";
import { getCurrentUser } from "@/lib/auth/current-user";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { enableUserman, push, usermanClient, VERSION } from "./helpers/api";
import { createUser, resetDatabase, roleSlugs, signInAs } from "./helpers/data";
import { jar } from "./helpers/jar";
import { FakeRealm } from "./helpers/keycloak";

// Keycloak's side of the code exchange: whoever `login` says is signing in.
const keycloak = vi.hoisted(() => ({ claims: {} as Record<string, unknown>, roles: ["scout-access"] }));
vi.mock("openid-client", () => ({
  authorizationCodeGrant: async () => ({
    claims: () => keycloak.claims,
    access_token: `x.${Buffer.from(JSON.stringify({ realm_access: { roles: keycloak.roles } })).toString("base64url")}.x`,
    id_token: "id",
  }),
}));
vi.mock("@/lib/auth/oidc", async (original) => ({
  ...(await original<typeof import("@/lib/auth/oidc")>()),
  getOidcConfig: async () => ({}),
}));

let realm: FakeRealm;
beforeAll(async () => {
  realm = await FakeRealm.start();
});
afterAll(() => realm.stop());
beforeEach(async () => {
  keycloak.roles = ["scout-access"];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await resetDatabase();
});

/** Sign in through the real callback. Returns where the browser is sent. */
async function login(person: { sub: string; email: string; name?: string }): Promise<string> {
  keycloak.claims = { iss: realm.issuer, name: "Sam Okafor", ...person };
  jar.set("scout_pkce", "v");
  jar.set("scout_state", "s");
  const res = await callback(new NextRequest("https://scout.example.test/api/auth/callback?code=c&state=s"));
  const cookie = res.cookies.get(SESSION_COOKIE);
  if (cookie?.value) jar.set(SESSION_COOKIE, cookie.value);
  else if (cookie) jar.delete(SESSION_COOKIE);
  return res.headers.get("location")!.replace("https://scout.example.test", "");
}

const loginPage = async (error?: string) =>
  renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ error }) }));

describe("with the integration off", () => {
  it("creates new users and gives them DEFAULT_ROLE once", async () => {
    vi.stubEnv("DEFAULT_ROLE", "Team Member");
    expect(await login({ sub: "a", email: "A@example.org" })).toBe("/");
    const user = await db.user.findUniqueOrThrow({ where: { sub: "a" } });
    expect(user).toMatchObject({ email: "a@example.org", name: "Sam Okafor", managedByUserman: false });
    expect((await getCurrentUser())?.roles).toEqual(["Team Member"]);

    await db.userRole.deleteMany();
    await login({ sub: "a", email: "a@example.org" });
    expect(await roleSlugs(user.id)).toEqual([]);
  });

  it("stores the Administrator role for ADMIN_EMAILS, without DEFAULT_ROLE on top", async () => {
    vi.stubEnv("ADMIN_EMAILS", "a@example.org");
    vi.stubEnv("DEFAULT_ROLE", "Team Member");
    await login({ sub: "a", email: "a@example.org" });
    const user = await db.user.findUniqueOrThrow({ where: { sub: "a" } });
    expect(await roleSlugs(user.id)).toEqual(["administrator"]);
  });

  it("ignores the login policy", async () => {
    vi.stubEnv("USERMAN_LOGIN_POLICY", "strict");
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/");
    expect(await db.accessRequest.count()).toBe(0);
  });

  it("still wants KEYCLOAK_REQUIRED_ROLE", async () => {
    keycloak.roles = ["something-else"];
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=forbidden");
    expect(await db.user.count()).toBe(0);
  });

  it("links the roster entry with the same address, and survives two of them", async () => {
    await db.personnel.create({ data: { name: "Sam", email: "A@example.org" } });
    await login({ sub: "a", email: "a@example.org" });
    expect(await db.personnel.count({ where: { user: { sub: "a" } } })).toBe(1);

    await db.personnel.createMany({ data: [{ name: "B", email: "b@example.org" }, { name: "B2", email: "b@example.org" }] });
    expect(await login({ sub: "b", email: "b@example.org" })).toBe("/");
    expect(await db.personnel.count({ where: { user: { sub: "b" } } })).toBe(0);
  });

  it("follows a changed address, keeping the account and its roles", async () => {
    await login({ sub: "a", email: "old@example.org" });
    const before = await db.user.findUniqueOrThrow({ where: { sub: "a" } });
    await db.userRole.create({ data: { userId: before.id, roleId: (await db.role.findUniqueOrThrow({ where: { slug: "observer" } })).id } });

    expect(await login({ sub: "a", email: "new@example.org" })).toBe("/");
    expect(await db.user.findMany()).toMatchObject([{ id: before.id, email: "new@example.org" }]);
    expect((await getCurrentUser())?.roles).toEqual(["Observer"]);
  });

  it("keeps the old address when somebody else has the new one", async () => {
    await login({ sub: "a", email: "a@example.org" });
    await createUser({ sub: "b", email: "b@example.org" });
    expect(await login({ sub: "a", email: "b@example.org" })).toBe("/");
    expect(await db.user.findUniqueOrThrow({ where: { sub: "a" } })).toMatchObject({ email: "a@example.org" });
  });

  it("refuses a new identity whose address belongs to another", async () => {
    vi.stubEnv("ADMIN_EMAILS", "a@example.org");
    const owner = await createUser({ sub: "a", email: "a@example.org", roles: ["administrator"] });
    expect(await login({ sub: "intruder", email: "a@example.org" })).toBe("/login?error=conflict");
    expect(await getCurrentUser()).toBeNull();
    expect(await db.user.findMany()).toEqual([owner]);
    expect(await loginPage("conflict")).toContain("already uses your email address");
  });

  it("still lets a user with no sub claim their account by signing in", async () => {
    const row = await createUser({ email: "a@example.org", roles: ["observer"] });
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/");
    expect((await getCurrentUser())?.id).toBe(row.id);
  });

  it("never lets a login claim the dev user", async () => {
    await createUser({ email: "dev@scout.local", roles: ["administrator"] });
    expect(await login({ sub: "a", email: "dev@scout.local" })).toBe("/login?error=conflict");
  });

  it("keeps the AUTH_DISABLED dev user working", async () => {
    vi.stubEnv("AUTH_DISABLED", "true");
    expect(await getCurrentUser()).toMatchObject({ email: "dev@scout.local", roles: ["Administrator"] });
    expect((await getCurrentUser())?.permissions.has("admin.users")).toBe(true);
  });
});

describe("sessions", () => {
  it("belong to a sub, not an address", async () => {
    await createUser({ sub: "a", email: "a@example.org" });
    await signInAs({ sub: "b", email: "a@example.org" });
    expect(await getCurrentUser()).toBeNull();
  });

  it("don't loop at /login once the user is deactivated", async () => {
    const user = await createUser({ sub: "a", email: "a@example.org" });
    await signInAs({ sub: "a", email: "a@example.org" });
    await expect(loginPage()).rejects.toThrow("REDIRECT /");
    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect(await loginPage()).toContain("isn&#x27;t active");
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=inactive");
    expect(jar.has(SESSION_COOKIE)).toBe(false);
  });
});

describe("managed users", () => {
  beforeEach(async () => {
    enableUserman(realm);
    await usermanClient(realm).put("s1", push("s1"));
  });

  it("change nothing but lastLoginAt by signing in", async () => {
    vi.stubEnv("DEFAULT_ROLE", "Observer");
    vi.stubEnv("ADMIN_EMAILS", "changed@example.org");
    const before = await db.user.findUniqueOrThrow({ where: { sub: "s1" }, include: { roles: true, personnel: true } });
    expect(await login({ sub: "s1", email: "changed@example.org", name: "Other Name" })).toBe("/");
    const after = await db.user.findUniqueOrThrow({ where: { sub: "s1" }, include: { roles: true, personnel: true } });
    expect(after.lastLoginAt).toBeInstanceOf(Date);
    expect({ ...after, lastLoginAt: null }).toEqual(before);
  });

  it("get administrator permissions from ADMIN_EMAILS without the role being stored", async () => {
    await login({ sub: "s1", email: "s1@example.org" });
    expect((await getCurrentUser())?.permissions.has("admin.users")).toBe(false);
    vi.stubEnv("ADMIN_EMAILS", "S1@example.org");
    expect((await getCurrentUser())?.permissions.has("admin.users")).toBe(true);
    const { id } = await db.user.findUniqueOrThrow({ where: { sub: "s1" } });
    expect(await roleSlugs(id)).toEqual(["team-member"]);
  });
});

describe("the legacy policy", () => {
  beforeEach(() => enableUserman(realm));

  it("still creates new users at sign-in", async () => {
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/");
    expect(await db.user.count()).toBe(1);
  });

  it("never links by address, even a user with no sub", async () => {
    await createUser({ email: "a@example.org" });
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=conflict");
  });
});

describe("the strict policy", () => {
  beforeEach(() => {
    enableUserman(realm);
    vi.stubEnv("USERMAN_LOGIN_POLICY", "strict");
  });

  it("records one request however often someone tries", async () => {
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=pending");
    const first = await db.accessRequest.findFirstOrThrow();
    expect(await login({ sub: "a", email: "new@example.org", name: "Sam New" })).toBe("/login?error=pending");
    expect(await loginPage("pending")).toContain("isn&#x27;t set up in Scout yet");

    expect(await db.user.count()).toBe(0);
    const [request, ...rest] = await db.accessRequest.findMany();
    expect(rest).toEqual([]);
    expect(request).toMatchObject({ id: first.id, email: "new@example.org", name: "Sam New", status: "PENDING" });
    expect(request.firstSeenAt).toEqual(first.firstSeenAt);
    expect(request.lastSeenAt.getTime()).toBeGreaterThan(first.lastSeenAt.getTime());

    expect((await usermanClient(realm).accessRequests()).body).toEqual({
      requests: [
        {
          id: first.id,
          sub: "a",
          issuer: realm.issuer,
          email: "new@example.org",
          firstName: "Sam",
          lastName: "New",
          firstSeenAt: first.firstSeenAt.toISOString(),
          lastSeenAt: request.lastSeenAt.toISOString(),
          status: "pending",
        },
      ],
    });
  });

  it("goes from a request, to a local user, to a managed one", async () => {
    const api = usermanClient(realm);
    vi.stubEnv("ADMIN_EMAILS", "boss@example.org");
    // The first administrator, on an empty system.
    expect(await login({ sub: "boss", email: "boss@example.org" })).toBe("/");
    const boss = await db.user.findUniqueOrThrow({ where: { sub: "boss" } });
    expect(await roleSlugs(boss.id)).toEqual(["administrator"]);

    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=pending");
    const request = await db.accessRequest.findFirstOrThrow();
    const observer = await db.role.findUniqueOrThrow({ where: { slug: "observer" } });
    await signInAs({ sub: "boss", email: "boss@example.org" });
    expect(await approveAccessRequest(request.id, [observer.id])).toEqual({ ok: true });
    expect((await api.accessRequests()).body).toEqual({ requests: [] });

    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/");
    const local = await db.user.findUniqueOrThrow({ where: { sub: "a" } });
    expect(local.managedByUserman).toBe(false);
    expect(await roleSlugs(local.id)).toEqual(["observer"]);

    expect((await api.put("a", push("a"))).body).toMatchObject({ applied: true, id: local.id });
    expect(await db.user.findUniqueOrThrow({ where: { sub: "a" } })).toMatchObject({ managedByUserman: true });
    expect(await roleSlugs(local.id)).toEqual(["team-member"]);
  });

  it("closes the request of someone Userman then pushes", async () => {
    await login({ sub: "a", email: "a@example.org" });
    await usermanClient(realm).put("a", push("a", { source: { version: VERSION } }));
    expect(await db.accessRequest.findFirstOrThrow()).toMatchObject({ status: "APPROVED" });
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/");
  });

  it("doesn't reopen a rejected request", async () => {
    await login({ sub: "a", email: "a@example.org" });
    await db.accessRequest.updateMany({ data: { status: "REJECTED" } });
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=pending");
    expect(await db.accessRequest.findFirstOrThrow()).toMatchObject({ status: "REJECTED" });
  });

  it("doesn't let ADMIN_EMAILS take over an existing account", async () => {
    vi.stubEnv("ADMIN_EMAILS", "a@example.org");
    await createUser({ sub: "owner", email: "a@example.org" });
    expect(await login({ sub: "a", email: "a@example.org" })).toBe("/login?error=pending");
    expect(await db.user.count()).toBe(1);
  });
});
