/**
 * Med plan facility selection. Generation computes every active facility's
 * ETA once and stores it as a snapshot on the note; picks are applied on top
 * so changing one re-renders the plan without another routing call.
 *
 * Pure (no DB / config access) so the picker can be built anywhere.
 */
import type { TemplateContext } from "./template";

/** Trauma centers are hospitals too: they also compete for the Hospital row. */
export const TRAUMA_SLUG = "trauma-center";
export const HOSPITAL_SLUG = "hospital";

export type Candidate = {
  id: string;
  name: string;
  /** Slug of the facility's own category (a Hospital-row candidate may be a trauma center). */
  categorySlug: string;
  /** "I", "II", "III" or "" (older snapshots lack it; see traumaLevel). */
  traumaLevel?: string;
  extras: string;
  address: string;
  phone: string;
  eta: string;
  etaShort: string;
  air: string;
  airMin: string;
  /** Facility coordinates (older snapshots lack them). */
  lat?: number;
  lng?: number;
};

export type SnapshotCategory = {
  id: string;
  slug: string;
  name: string;
  label: string;
  isAero: boolean;
  /** Closest first. */
  candidates: Candidate[];
};

export type PlanSnapshot = {
  version: 1;
  /** Everything except `facilities`, ready for the template. */
  context: TemplateContext;
  categories: SnapshotCategory[];
  /** name/address were added later; older snapshots only have label. */
  lz: { label: string; coords: string; name?: string; address?: string } | null;
  /** Target the times were computed from (older snapshots lack it). */
  origin?: { lat: number; lng: number };
};

/** { [categoryId]: facilityId | "none" } */
export type FacilityChoices = Record<string, string>;

export const NONE = "none";

export function parseChoices(value: unknown): FacilityChoices {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

export function parseSnapshot(params: unknown): PlanSnapshot | null {
  const snap = (params as { snapshot?: PlanSnapshot } | null)?.snapshot;
  return snap?.version === 1 ? snap : null;
}

/**
 * Resolve each category to the facility it lists (or null when omitted).
 *
 * Default: the closest candidate. The Hospital row's default is dropped when
 * its closest candidate is the trauma center already listed above it — no
 * point listing a farther hospital. An explicit pick of that same trauma
 * center for Hospital is dropped for the same reason.
 */
export function resolvePicks(snapshot: PlanSnapshot, choices: FacilityChoices) {
  const picks = new Map<string, Candidate | null>();
  const pick = (cat: SnapshotCategory): Candidate | null => {
    const choice = choices[cat.id];
    if (choice === NONE) return null;
    return cat.candidates.find((c) => c.id === choice) ?? cat.candidates[0] ?? null;
  };
  for (const cat of snapshot.categories) picks.set(cat.id, pick(cat));

  const trauma = snapshot.categories.find((c) => c.slug === TRAUMA_SLUG);
  const hospital = snapshot.categories.find((c) => c.slug === HOSPITAL_SLUG);
  if (trauma && hospital) {
    const traumaPick = picks.get(trauma.id);
    if (traumaPick && picks.get(hospital.id)?.id === traumaPick.id) picks.set(hospital.id, null);
  }
  return picks;
}

/** A candidate's trauma level, read from its qualifiers in older snapshots. */
function traumaLevel(c: Candidate): string {
  return c.traumaLevel ?? c.extras.match(/^Lvl (\w+)/)?.[1] ?? "";
}

/** "Level II, not Level I" for a listed trauma center that falls short; some missions need a Level I. */
function belowLevelI(cat: SnapshotCategory, c: Candidate): string {
  const level = cat.slug === TRAUMA_SLUG ? traumaLevel(c) : "";
  return level && level !== "I" ? `Level ${level}, not Level I` : "";
}

/** Template key for a category: its slug in camelCase ("trauma-center" → "traumaCenter"). */
export function categoryKey(slug: string): string {
  return slug.replace(/[^A-Za-z0-9]+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9]/g, "");
}

/**
 * Picked facilities for the template: `facilities` (category order) and
 * `facility` keyed by category, for templates that lay categories out in
 * their own order — {{#facility.hospital}}…{{/facility.hospital}}. An omitted
 * category is simply absent, so its section is skipped.
 *
 * A trauma center below Level I says so in its name, which every template
 * prints, rather than in a variable a customized one might not have.
 */
export function facilityContext(snapshot: PlanSnapshot, choices: FacilityChoices): TemplateContext {
  const picks = resolvePicks(snapshot, choices);
  const lz = snapshot.lz;
  const lzName = lz ? (lz.name ?? lz.label) : "";
  const lzAddress = lz?.address ?? "";
  const facilities: TemplateContext[] = [];
  const facility: TemplateContext = {};
  for (const cat of snapshot.categories) {
    const f = picks.get(cat.id);
    if (!f) continue;
    const aeroLz = cat.isAero && lz;
    const below = belowLevelI(cat, f);
    const row: TemplateContext = {
      categoryLabel: cat.label,
      categoryName: cat.name,
      isAero: cat.isAero,
      name: below ? `${f.name} (${below})` : f.name,
      // Not the level twice.
      extras: below ? f.extras.replace(/^Lvl \w+(, )?/, "") : f.extras,
      address: f.address,
      eta: f.eta,
      etaShort: f.etaShort,
      phone: f.phone,
      air: f.air,
      airMin: f.airMin,
      lzLabel: aeroLz ? lz.label : "",
      lzName: aeroLz ? lzName : "",
      lzAddress: aeroLz ? lzAddress : "",
      lzDescription: aeroLz ? [lzName, lzAddress].filter((v, i, a) => v && a.indexOf(v) === i).join(" — ") : "",
      lzCoords: aeroLz ? lz.coords : "",
    };
    facilities.push(row);
    facility[categoryKey(cat.slug)] = row;
  }
  return { facilities, facility };
}

export type PickerCategory = {
  id: string;
  name: string;
  /** Facility id, or "none". */
  selected: string;
  /** True when the selection is the automatic default. */
  isDefault: boolean;
  /** Why the row is omitted by default, if it is. */
  note: string;
  /** What to know about the selected facility before relying on it. */
  warning: string;
  options: { id: string; label: string }[];
  /** Google Maps directions from the target to the selected facility, for checking the ETA. */
  routeUrl: string;
};

const MAX_OPTIONS = 6;

/** What the UI needs to offer alternatives per category. */
export function buildPicker(snapshot: PlanSnapshot, choices: FacilityChoices): PickerCategory[] {
  const picks = resolvePicks(snapshot, choices);
  const traumaCat = snapshot.categories.find((c) => c.slug === TRAUMA_SLUG);
  const traumaPickId = traumaCat ? picks.get(traumaCat.id)?.id : undefined;
  return snapshot.categories
    .filter((cat) => cat.candidates.length > 0)
    .map((cat) => {
      const picked = picks.get(cat.id) ?? null;
      const selected = picked?.id ?? NONE;
      // The Hospital row never offers the trauma center already listed.
      const pool =
        cat.slug === HOSPITAL_SLUG ? cat.candidates.filter((c) => c.id !== traumaPickId) : cat.candidates;
      const shown = pool.slice(0, MAX_OPTIONS);
      // However far it is, a Level I can always be picked.
      const levelI = cat.slug === TRAUMA_SLUG ? pool.find((c) => traumaLevel(c) === "I") : undefined;
      if (levelI && !shown.includes(levelI)) shown.push(levelI);
      if (picked && !shown.some((c) => c.id === picked.id)) shown.push(picked);
      const hospitalCoveredByTrauma =
        cat.slug === HOSPITAL_SLUG && !picked && choices[cat.id] !== NONE;
      return {
        id: cat.id,
        name: cat.name,
        selected,
        isDefault: !(cat.id in choices),
        note: hospitalCoveredByTrauma ? "Closest hospital is the trauma center listed above" : "",
        warning: picked ? traumaWarning(cat, picked, levelI) : "",
        // Aircraft don't drive — no route to check for aeromedical rows.
        routeUrl: picked && !cat.isAero ? routeUrl(snapshot, picked) : "",
        options: shown.map((c) => ({
          id: c.id,
          label: `${c.name} — ${cat.isAero ? c.airMin || c.etaShort : c.etaShort}${
            cat.slug === HOSPITAL_SLUG && c.categorySlug === TRAUMA_SLUG ? " (trauma)" : ""
          }${cat.slug === TRAUMA_SLUG && traumaLevel(c) ? ` · Level ${traumaLevel(c)}` : ""}`,
        })),
      };
    });
}

/** For the med plan card: the listed trauma center isn't known to be a Level I. */
function traumaWarning(cat: SnapshotCategory, picked: Candidate, levelI: Candidate | undefined): string {
  if (cat.slug !== TRAUMA_SLUG || traumaLevel(picked) === "I") return "";
  const issue = belowLevelI(cat, picked) || "No trauma level on file, so this may not be a Level I";
  return `${issue}. ${levelI ? `Closest Level I: ${levelI.name}, ${levelI.etaShort}.` : "No Level I on file."}`;
}

/**
 * Google Maps directions link from the plan's target to a facility — opens
 * the same trip so its drive time can be checked against the plan.
 */
function routeUrl(snapshot: PlanSnapshot, c: Candidate): string {
  const origin = snapshot.origin;
  if (!origin || c.lat === undefined || c.lng === undefined) return "";
  const url = new URL("https://www.google.com/maps/dir/");
  url.searchParams.set("api", "1");
  url.searchParams.set("origin", `${origin.lat},${origin.lng}`);
  url.searchParams.set("destination", `${c.lat},${c.lng}`);
  url.searchParams.set("travelmode", "driving");
  return url.toString();
}

/** What a plan's times depend on. A change to any of these makes the plan stale. */
export type PlanInputs = {
  target: string;
  goTime: string | null;
  lz: string | null;
  staging: string | null;
};

export function inputsKey(inputs: PlanInputs): string {
  return JSON.stringify([inputs.target, inputs.goTime, inputs.lz, inputs.staging]);
}

/**
 * Snapshot of a mission's routing inputs. Takes locations in page order
 * (kind, then sortOrder) so the first TARGET and LZ match what's shown.
 */
export function planInputs(mission: {
  goTime: Date | null;
  locations: { kind: string; lat: number; lng: number }[];
  localEmsStagingLat: number | null;
  localEmsStagingLng: number | null;
}): PlanInputs {
  const point = (p: { lat: number; lng: number }) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  const target = mission.locations.find((l) => l.kind === "TARGET");
  const lz = mission.locations.find((l) => l.kind === "LZ");
  return {
    target: target ? point(target) : "",
    goTime: mission.goTime?.toISOString() ?? null,
    lz: lz ? point(lz) : null,
    staging:
      mission.localEmsStagingLat !== null && mission.localEmsStagingLng !== null
        ? point({ lat: mission.localEmsStagingLat, lng: mission.localEmsStagingLng })
        : null,
  };
}
