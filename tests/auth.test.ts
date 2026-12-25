import { generateKeyPair } from "jose";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, sealSession } from "@/lib/auth/session";
import { proxy } from "@/proxy";
import { enableUserman, ROUTES } from "./helpers/api";
import { createUser, resetDatabase, signInAs } from "./helpers/data";
import { FakeRealm } from "./helpers/keycloak";

let realm: FakeRealm;
beforeAll(async () => {
  realm = await FakeRealm.start();
  await resetDatabase();
});
afterAll(() => realm.stop());
beforeEach(() => {
  enableUserman(realm);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

async function expectRefused(res: Response) {
  expect(res.status).toBe(401);
  expect(res.headers.get("location")).toBeNull();
  expect(await res.json()).toEqual({ message: expect.any(String) });
}

const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

describe.each(ROUTES)("$name", ({ call }) => {
  it("refuses a request with no token", async () => {
    await expectRefused(await call());
  });

  it("refuses everything while the feature is off", async () => {
    vi.stubEnv("USERMAN_ENABLED", "");
    await expectRefused(await call(bearer(await realm.token())));
  });

  it("refuses a session cookie, even an administrator's", async () => {
    const admin = { sub: "admin-sub", email: "admin@example.org" };
    await createUser({ ...admin, roles: ["administrator"] });
    await signInAs(admin);
    const sealed = await sealSession({ ...admin, name: "Admin" });
    await expectRefused(await call({ headers: { Cookie: `${SESSION_COOKIE}=${sealed}` } }));
    await resetDatabase();
  });

  it("still wants a token when AUTH_DISABLED is true", async () => {
    vi.stubEnv("AUTH_DISABLED", "true");
    await expectRefused(await call());
  });
});

describe("bearer tokens", () => {
  const { call } = ROUTES[0];

  it("accepts the provisioner's", async () => {
    expect((await call(bearer(await realm.token()))).status).toBe(200);
  });

  it("refuses one without the provisioner role", async () => {
    await expectRefused(await call(bearer(await realm.token({ roles: ["scout-access"] }))));
  });

  it("follows USERMAN_PROVISIONER_ROLE", async () => {
    vi.stubEnv("USERMAN_PROVISIONER_ROLE", "roster-sync");
    await expectRefused(await call(bearer(await realm.token())));
    expect((await call(bearer(await realm.token({ roles: ["roster-sync"] })))).status).toBe(200);
  });

  it("refuses an expired one, and one that never expires", async () => {
    await expectRefused(await call(bearer(await realm.token({ expiresIn: -60 }))));
    await expectRefused(await call(bearer(await realm.token({ expiresIn: null }))));
  });

  it("refuses another issuer's", async () => {
    await expectRefused(await call(bearer(await realm.token({ issuer: "https://other.example.test/realms/x" }))));
  });

  it("refuses one signed with another key", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    await expectRefused(await call(bearer(await realm.token({ key: privateKey }))));
  });

  it("refuses an unsigned one, and nonsense", async () => {
    const [, payload] = (await realm.token()).split(".");
    const none = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    await expectRefused(await call(bearer(`${none}.${payload}.`)));
    await expectRefused(await call(bearer("nonsense")));
    await expectRefused(await call({ headers: { Authorization: `Basic ${await realm.token()}` } }));
  });

  it("refuses everyone while no issuer is set or it can't be reached", async () => {
    const good = bearer(await realm.token());
    vi.stubEnv("KEYCLOAK_ISSUER", "");
    await expectRefused(await call(good));
    vi.stubEnv("KEYCLOAK_ISSUER", "http://127.0.0.1:9/realms/test");
    await expectRefused(await call(good));
    vi.stubEnv("KEYCLOAK_ISSUER", realm.issuer);
    expect((await call(good)).status).toBe(200);
  });
});

describe("proxy", () => {
  const visit = (path: string) => proxy(new NextRequest(`https://scout.example.test${path}`));

  it("lets the provisioning API answer for itself", async () => {
    for (const path of ["/manifest", "/users", "/users/s1", "/users/s1/merge"]) {
      expect((await visit(`/api/userman/v1${path}`)).headers.get("location")).toBeNull();
    }
  });

  it("still sends everything else to /login", async () => {
    for (const path of ["/", "/admin", "/api/userman", "/api/userman/v10/users", "/api/push/subscribe"]) {
      expect((await visit(path)).headers.get("location")).toBe("https://scout.example.test/login");
    }
  });
});
