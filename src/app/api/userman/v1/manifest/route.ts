import { provisioning } from "@/lib/userman/route";

export function GET(request: Request) {
  return provisioning(request, async () => ({
    app: "scout",
    name: "Scout",
    contract: "1",
    auth: "keycloak-client-credentials",
    multiOrg: false,
  }));
}
