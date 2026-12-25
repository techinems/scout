import { provisioning } from "@/lib/userman/route";
import { grantCatalogue } from "@/lib/userman/users";

export function GET(request: Request) {
  return provisioning(request, grantCatalogue);
}
