import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { nearbyPlaces, placesEnabled } from "@/lib/google/places";
import { reverseGeocode } from "@/lib/google/geocode";

/**
 * What's at a pinned point: its street address (reverse geocoded) and the
 * named places right around it, closest first.
 */
export async function GET(request: NextRequest) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!placesEnabled()) return NextResponse.json({ enabled: false, address: null, places: [] }, { status: 503 });

  const lat = Number(request.nextUrl.searchParams.get("lat"));
  const lng = Number(request.nextUrl.searchParams.get("lng"));
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return NextResponse.json({ error: "Invalid coordinates" }, { status: 400 });
  }

  const [address, places] = await Promise.all([
    reverseGeocode(lat, lng).catch((err) => {
      console.error("Reverse geocode failed:", err);
      return null;
    }),
    nearbyPlaces(lat, lng).catch((err) => {
      console.error("Nearby places failed:", err);
      return [];
    }),
  ]);
  return NextResponse.json({ enabled: true, address, places });
}
