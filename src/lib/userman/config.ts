/**
 * Userman integration settings (see "Userman integration" in the README).
 * Everything here is inert unless USERMAN_ENABLED is "true".
 */
export const usermanConfig = {
  get enabled(): boolean {
    return process.env.USERMAN_ENABLED?.trim().toLowerCase() === "true";
  },
  /**
   * Strict sign-in admits only people Userman (or an administrator) has added,
   * so it applies only while the integration is on. Otherwise it would lock
   * everybody out.
   */
  get strictLogin(): boolean {
    return this.enabled && process.env.USERMAN_LOGIN_POLICY?.trim().toLowerCase() === "strict";
  },
  get provisionerRole(): string {
    return process.env.USERMAN_PROVISIONER_ROLE?.trim() || "userman-provisioner";
  },
  /** Email domain whose people belong in Userman, or null. */
  get primaryDomain(): string | null {
    return process.env.USERMAN_PRIMARY_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || null;
  },
};

/**
 * Whether Userman currently writes this user. With the integration off nobody
 * does, so the user goes back to being editable in Scout.
 */
export function isManaged(user: { managedByUserman: boolean } | null | undefined): boolean {
  return usermanConfig.enabled && Boolean(user?.managedByUserman);
}

export function onPrimaryDomain(email: string | null): boolean {
  const domain = usermanConfig.primaryDomain;
  return domain !== null && email !== null && email.toLowerCase().endsWith(`@${domain}`);
}
