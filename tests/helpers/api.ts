import { vi } from "vitest";
import * as accessRequests from "@/app/api/userman/v1/access-requests/route";
import * as grants from "@/app/api/userman/v1/grants/route";
import * as manifest from "@/app/api/userman/v1/manifest/route";
import * as merge from "@/app/api/userman/v1/users/[sub]/merge/route";
import * as rekey from "@/app/api/userman/v1/users/[sub]/rekey/route";
import * as user from "@/app/api/userman/v1/users/[sub]/route";
import * as users from "@/app/api/userman/v1/users/route";
import type { FakeRealm } from "./keycloak";

export type Json = Record<string, unknown>;
export type Reply = { status: number; body: Json };

/** Every route of the contract, called the way Next calls it. */
export const ROUTES: { name: string; call: (init?: RequestInit) => Promise<Response> }[] = [
  { name: "GET /manifest", call: (init) => manifest.GET(request("/manifest", init)) },
  { name: "GET /grants", call: (init) => grants.GET(request("/grants", init)) },
  { name: "GET /users", call: (init) => users.GET(request("/users", init)) },
  { name: "GET /users/{sub}", call: (init) => user.GET(request("/users/s1", init), context("s1")) },
  { name: "PUT /users/{sub}", call: (init) => user.PUT(request("/users/s1", { method: "PUT", ...init }), context("s1")) },
  {
    name: "DELETE /users/{sub}",
    call: (init) => user.DELETE(request("/users/s1", { method: "DELETE", ...init }), context("s1")),
  },
  {
    name: "POST /users/{sub}/rekey",
    call: (init) => rekey.POST(request("/users/s1/rekey", { method: "POST", ...init }), context("s1")),
  },
  {
    name: "POST /users/{sub}/merge",
    call: (init) => merge.POST(request("/users/s1/merge", { method: "POST", ...init }), context("s1")),
  },
  { name: "GET /access-requests", call: (init) => accessRequests.GET(request("/access-requests", init)) },
];

export function request(path: string, init?: RequestInit): Request {
  return new Request(`https://scout.example.test/api/userman/v1${path}`, init);
}

function context(sub: string) {
  return { params: Promise.resolve({ sub }) };
}

export function enableUserman(realm: FakeRealm) {
  vi.stubEnv("USERMAN_ENABLED", "true");
  vi.stubEnv("KEYCLOAK_ISSUER", realm.issuer);
}

/** The contract as Userman calls it, with a good token. */
export function usermanClient(realm: FakeRealm) {
  const send = async (run: (init: RequestInit) => Promise<Response>, method: string, body?: unknown): Promise<Reply> => {
    const res = await run({
      method,
      headers: { Authorization: `Bearer ${await realm.token()}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  return {
    manifest: () => send((i) => manifest.GET(request("/manifest", i)), "GET"),
    grants: () => send((i) => grants.GET(request("/grants", i)), "GET"),
    list: (query = "") => send((i) => users.GET(request(`/users${query}`, i)), "GET"),
    get: (sub: string) => send((i) => user.GET(request("/users/x", i), context(sub)), "GET"),
    put: (sub: string, body: unknown) => send((i) => user.PUT(request("/users/x", i), context(sub)), "PUT", body),
    remove: (sub: string) => send((i) => user.DELETE(request("/users/x", i), context(sub)), "DELETE"),
    rekey: (sub: string, newSub: string) =>
      send((i) => rekey.POST(request("/users/x/rekey", i), context(sub)), "POST", { newSub }),
    merge: (sub: string, absorbed: Json) =>
      send((i) => merge.POST(request("/users/x/merge", i), context(sub)), "POST", { absorbed }),
    accessRequests: (query = "?status=pending") =>
      send((i) => accessRequests.GET(request(`/access-requests${query}`, i)), "GET"),
  };
}

/** A real millisecond timestamp, as Userman sends: far past a 32-bit integer. */
export const VERSION = 1_790_000_000_000;

export function push(sub: string, overrides: Json & { profile?: Json; source?: Json } = {}) {
  const { profile, source, ...rest } = overrides;
  return {
    sub,
    active: true,
    grants: ["person", "role:team-member"],
    ...rest,
    profile: profile ?? {
      firstName: "Jordan",
      lastName: "Reyes",
      email: `${sub}@example.org`,
      phone: "5085550100",
      badgeNumber: null,
    },
    source: { system: "userman", personId: "p1", version: VERSION, ...source },
  };
}
