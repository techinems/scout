import { afterAll, afterEach, beforeEach, inject, vi } from "vitest";
import { createDatabase, dropDatabase } from "./postgres";

const databaseUrl = await createDatabase(inject("serverUrl"), inject("templateUrl"));
afterAll(() => dropDatabase(inject("serverUrl"), databaseUrl));

// Set before any app module loads, and not left to whatever the shell has.
process.env.DATABASE_URL = databaseUrl;

const BASE_ENV: Record<string, string> = {
  APP_URL: "https://scout.example.test",
  AUTH_DISABLED: "false",
  SESSION_SECRET: "test-secret-test-secret-test-secret!",
  KEYCLOAK_ISSUER: "",
  KEYCLOAK_REQUIRED_ROLE: "scout-access",
  ADMIN_EMAILS: "",
  DEFAULT_ROLE: "",
  USERMAN_ENABLED: "",
  USERMAN_LOGIN_POLICY: "",
  USERMAN_PROVISIONER_ROLE: "",
  USERMAN_PRIMARY_DOMAIN: "",
  // No key: distances are straight lines and nothing calls Google.
  GOOGLE_MAPS_API_KEY: "",
  VAPID_PUBLIC_KEY: "",
  VAPID_PRIVATE_KEY: "",
};

beforeEach(() => {
  for (const [key, value] of Object.entries(BASE_ENV)) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

vi.mock("next/headers", async () => {
  const { jar } = await import("./jar");
  return {
    cookies: async () => ({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
    }),
  };
});
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
