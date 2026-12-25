import "server-only";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { authConfig } from "@/lib/auth/config";
import { normalizeIssuer } from "./access-requests";
import { usermanConfig } from "./config";

/**
 * The gate for /api/userman/v1: a Keycloak client-credentials token from the
 * login realm, carrying the provisioner realm role. A session cookie never
 * counts, and neither does AUTH_DISABLED.
 */

type Realm = { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> };

let cached: { configured: string; realm: Promise<Realm> } | null = null;

async function discover(configured: string): Promise<Realm> {
  const res = await fetch(`${configured}/.well-known/openid-configuration`, {
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`OIDC discovery answered ${res.status}`);
  const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
  if (!doc.jwks_uri || !doc.issuer || normalizeIssuer(doc.issuer) !== configured) {
    throw new Error("OIDC discovery named a different issuer, or no keys");
  }
  return { issuer: doc.issuer, keys: createRemoteJWKSet(new URL(doc.jwks_uri)) };
}

/** Signing keys of KEYCLOAK_ISSUER. jose refetches them when a key rotates. */
function getRealm(): Promise<Realm> {
  const configured = normalizeIssuer(authConfig.issuer);
  if (cached?.configured !== configured) {
    const realm = discover(configured);
    cached = { configured, realm };
    // Never remember a failure: Keycloak may only have been restarting.
    realm.catch(() => {
      if (cached?.realm === realm) cached = null;
    });
  }
  return cached!.realm;
}

/** Null when the caller is Userman, else the reason for a 401. */
export async function refuseProvisioner(request: Request): Promise<string | null> {
  if (!usermanConfig.enabled || !authConfig.issuer) return "Userman provisioning is not configured";

  const token = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return "A bearer token is required";

  let roles: unknown;
  try {
    const realm = await getRealm();
    const { payload } = await jwtVerify(token, realm.keys, {
      issuer: realm.issuer,
      requiredClaims: ["exp"],
      clockTolerance: 5,
    });
    roles = (payload.realm_access as { roles?: unknown } | undefined)?.roles;
  } catch (err) {
    // The reason goes to the log only; the token never does.
    console.warn("[userman] token refused:", err instanceof Error ? err.message : err);
    return "Invalid provisioning token";
  }
  if (!Array.isArray(roles) || !roles.includes(usermanConfig.provisionerRole)) {
    return `The token does not carry the ${usermanConfig.provisionerRole} realm role`;
  }
  return null;
}
