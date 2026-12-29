import "server-only";

export type LatLng = { lat: number; lng: number };

export type RouteLeg = {
  destinationIndex: number;
  /** Drive time in minutes. Null when only straight-line fallback was possible. */
  durationMin: number | null;
  distanceMeters: number;
  /** True when values are straight-line estimates, not routed. */
  estimate: boolean;
  /** Google answered that no drivable route exists, rather than failing. */
  noRoute?: boolean;
};

/**
 * Traffic-aware drive matrix from one origin to many destinations using the
 * Routes API. Falls back to haversine straight-line distances when no key is
 * configured, flagged so the UI and note can say so.
 */
export async function driveMatrix(
  origin: LatLng,
  destinations: LatLng[],
  departureTime: Date | null,
): Promise<{ legs: RouteLeg[]; trafficAware: boolean }> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) {
    return {
      trafficAware: false,
      legs: destinations.map((d, i) => ({
        destinationIndex: i,
        durationMin: null,
        distanceMeters: haversineMeters(origin, d),
        estimate: true,
      })),
    };
  }

  // Routes API requires a future departureTime for TRAFFIC_AWARE routing.
  const now = Date.now();
  const departure =
    departureTime && departureTime.getTime() > now + 60_000 ? departureTime : new Date(now + 120_000);

  const res = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,condition",
    },
    body: JSON.stringify({
      origins: [{ waypoint: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } } }],
      destinations: destinations.map((d) => ({
        waypoint: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
      })),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      departureTime: departure.toISOString(),
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Routes API HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  const rows = (await res.json()) as MatrixElement[];
  return { legs: parseMatrix(rows, origin, destinations), trafficAware: true };
}

export type MatrixElement = {
  originIndex?: number;
  destinationIndex?: number;
  duration?: string;
  distanceMeters?: number;
  condition?: string;
  status?: { code?: number; message?: string };
};

/**
 * Turn computeRouteMatrix elements into one leg per destination, in order.
 *
 * The API speaks proto3 JSON, which omits zero values: the element for
 * destination 0 has no `destinationIndex`, and a 0 m route has no
 * `distanceMeters`. Missing indexes therefore mean 0. Destinations with no
 * drivable route (or an element error) fall back to a straight-line
 * estimate instead of silently disappearing from the plan.
 */
export function parseMatrix(rows: MatrixElement[], origin: LatLng, destinations: LatLng[]): RouteLeg[] {
  const routed = new Map<number, RouteLeg>();
  const noRoute = new Set<number>();
  for (const row of rows) {
    if ((row.originIndex ?? 0) !== 0) continue;
    const index = row.destinationIndex ?? 0;
    if (index < 0 || index >= destinations.length || routed.has(index)) continue;
    if (row.condition === "ROUTE_NOT_FOUND" && (row.status?.code ?? 0) === 0) noRoute.add(index);
    if (row.condition !== "ROUTE_EXISTS" || (row.status?.code ?? 0) !== 0) continue;
    const seconds = row.duration ? Number.parseFloat(row.duration) : NaN;
    if (!Number.isFinite(seconds)) continue;
    routed.set(index, {
      destinationIndex: index,
      durationMin: seconds / 60,
      distanceMeters: row.distanceMeters ?? 0,
      estimate: false,
    });
  }
  return destinations.map(
    (d, i) =>
      routed.get(i) ?? {
        destinationIndex: i,
        durationMin: null,
        distanceMeters: haversineMeters(origin, d),
        estimate: true,
        noRoute: noRoute.has(i),
      },
  );
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
