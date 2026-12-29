import { appConfig } from "@/lib/app-config";

/**
 * True when a mission role / roster title contains one of
 * MEDCON_ROLE_KEYWORDS as whole words. Spaces in a keyword also match
 * hyphens or nothing, so "med con" matches "Med-Con" and "medcon".
 */
const patterns = appConfig.medconKeywords.map((keyword) => {
  const words = keyword.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\b${words.join("[\\s-]*")}\\b`, "i");
});

export function isMedconText(text: string): boolean {
  return patterns.some((p) => p.test(text));
}

type Person = { id: string; name: string; phone: string; title: string };

/**
 * A mission's medical direction: its assigned medical directors, plus any
 * assignment whose role or title matches MEDCON_ROLE_KEYWORDS (older missions
 * modeled them as crew members). Each person once.
 */
export function medconPeople<P extends Person>(mission: {
  medicalDirectors: { personnel: P }[];
  assignments: { role: string; personnel: P }[];
}): P[] {
  const people = [
    ...mission.medicalDirectors.map((d) => d.personnel),
    ...mission.assignments.filter((a) => isMedconText(a.role) || isMedconText(a.personnel.title)).map((a) => a.personnel),
  ];
  return people.filter((p, i) => people.findIndex((q) => q.id === p.id) === i);
}
