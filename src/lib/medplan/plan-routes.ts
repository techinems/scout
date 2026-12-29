import "server-only";
import { driveMatrix, haversineMeters, type LatLng, type RouteLeg } from "@/lib/google/routes";

/** Drive times barely change within these, so a plan's saved ones still hold. */
const SAME_PLACE_METERS = 400;
const SAME_TIME_MS = 30 * 60_000;

type SavedLeg = LatLng & Pick<RouteLeg, "durationMin" | "distanceMeters">;

/** Routing results kept with a plan, so regenerating it doesn't ask again. */
export type SavedRoutes = {
  /**
   * The target and go-time everything here was routed with. They stay as they
   * were when a small change is let through, so small changes can't add up.
   */
  origin: LatLng;
  goTime: string | null;
  /** When they were routed (plans from before this was kept lack it). */
  fetchedAt?: string;
  /** From the target to each facility, found again by its coordinates. */
  legs: SavedLeg[];
  /** From Local EMS staging (the coordinates) to the target. */
  staging: SavedLeg | null;
};

export function parseRoutes(params: unknown): SavedRoutes | null {
  const routes = (params as { routes?: SavedRoutes } | null)?.routes;
  return routes?.origin && Array.isArray(routes.legs) ? routes : null;
}

function stillHolds(saved: SavedRoutes, target: LatLng, goTime: Date | null): boolean {
  if (haversineMeters(saved.origin, target) > SAME_PLACE_METERS) return false;
  if (!saved.goTime || !goTime) return !saved.goTime && !goTime;
  return Math.abs(new Date(saved.goTime).getTime() - goTime.getTime()) < SAME_TIME_MS;
}

/** Worth keeping: a real route, or the answer that there is none. */
const settled = (leg: RouteLeg) => leg.durationMin !== null || leg.noRoute === true;

const toSaved = (from: LatLng, leg: RouteLeg): SavedLeg => ({
  lat: from.lat,
  lng: from.lng,
  durationMin: leg.durationMin,
  distanceMeters: leg.distanceMeters,
});

/**
 * Drive times for a plan. Reuses the last plan's unless the target or go-time
 * has changed significantly; otherwise only asks for what those lack, such as
 * a facility added since. Throws if the facilities can't be routed.
 */
export async function planRoutes({
  saved,
  target,
  goTime,
  facilities,
  staging,
}: {
  saved: SavedRoutes | null;
  target: LatLng;
  goTime: Date | null;
  facilities: LatLng[];
  staging: LatLng | null;
}): Promise<{
  /** One per facility, in order. */
  legs: SavedLeg[];
  staging: SavedLeg | null;
  trafficAware: boolean;
  /** To keep with the new plan; null when nothing was really routed. */
  routes: SavedRoutes | null;
}> {
  const kept = saved && stillHolds(saved, target, goTime) ? saved : null;
  // Anything new is routed like the rest, so the times stay comparable.
  const origin = kept?.origin ?? { lat: target.lat, lng: target.lng };
  const departure = kept ? (kept.goTime ? new Date(kept.goTime) : null) : goTime;

  const find = (legs: SavedLeg[], f: LatLng) => legs.find((l) => l.lat === f.lat && l.lng === f.lng);
  const keptLegs = kept?.legs ?? [];
  const missing = facilities.filter((f) => !find(keptLegs, f));
  let trafficAware = kept !== null;
  let fresh: SavedLeg[] = [];
  let freshSettled: SavedLeg[] = [];
  if (missing.length > 0) {
    const matrix = await driveMatrix(origin, missing, departure);
    trafficAware ||= matrix.trafficAware;
    fresh = matrix.legs.map((leg) => toSaved(missing[leg.destinationIndex], leg));
    freshSettled = fresh.filter((_, i) => settled(matrix.legs[i]));
  }

  let stagingLeg: SavedLeg | null = null;
  let keepStaging = false;
  if (staging) {
    if (kept?.staging && haversineMeters(kept.staging, staging) <= SAME_PLACE_METERS) {
      stagingLeg = kept.staging;
      keepStaging = true;
    } else {
      try {
        const leg = (await driveMatrix(staging, [origin], departure)).legs[0];
        stagingLeg = toSaved(staging, leg);
        keepStaging = settled(leg);
      } catch (err) {
        console.error("Local EMS staging ETA failed:", err);
      }
    }
  }

  const legs = facilities.map((f) => (find(keptLegs, f) ?? find(fresh, f))!);
  return {
    legs,
    staging: stagingLeg,
    trafficAware,
    routes: trafficAware
      ? {
          origin,
          goTime: departure?.toISOString() ?? null,
          fetchedAt: kept ? kept.fetchedAt : new Date().toISOString(),
          legs: [...keptLegs, ...freshSettled],
          staging: keepStaging ? stagingLeg : null,
        }
      : null,
  };
}
