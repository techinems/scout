/**
 * Towns, as read from an address. Pure, so the target address form can tell
 * which town is being typed without asking the server.
 */
export type Town = { name: string; state: string };

/** A town's EMS agency. Its point of contact is left to each mission. */
export type LocalEms = {
  localEmsName: string;
  localEmsDispatchPhone: string;
};

/** What Scout has saved about a town. */
export type TownRecord = Town & {
  id: string;
  ems: LocalEms;
  notes: { id: string; text: string; by: string }[];
};

/**
 * Town and state of an address like "455 Main St, Worcester, MA 01608(, USA)".
 * Null when nothing marks where the state is, as in a freeform description.
 * The state is "" when there is only a ZIP.
 */
export function splitTown(address: string): Town | null {
  const parts = address
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length && /^(USA|United States)$/i.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  const state = last.match(/^([A-Z]{2})(\s+\d{5}(-\d{4})?)?$/)?.[1];
  if (!state && !/^\d{5}(-\d{4})?$/.test(last)) return null;
  return { name: parts[parts.length - 2], state: state ?? "" };
}

/** The town notes are kept under, or null if the address doesn't give one. */
export function townOf(address: string): Town | null {
  const town = splitTown(address);
  // "123 Main St, MA" has no town yet, only a street.
  return town && town.state && !/^\d/.test(town.name) ? town : null;
}

/** "Town of St. Albans", "VT" and "st albans", "vt" are the same place. */
export function townKey({ name, state }: Town): string {
  const plain = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[\s-]+/g, " ")
    .trim()
    .replace(/^(town|city|village) of /, "");
  return `${plain}|${state.trim().toUpperCase()}`;
}

export function hasEms(ems: LocalEms): boolean {
  return Object.values(ems).some(Boolean);
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * What a town's agency would add to a mission's Local EMS. Nothing already
 * entered changes, and one agency's number is never put with another's name.
 */
export function emsToFill(mission: LocalEms, town: LocalEms): Partial<LocalEms> {
  const fill: Partial<LocalEms> = {};
  if (mission.localEmsName && town.localEmsName && !sameName(mission.localEmsName, town.localEmsName)) return fill;
  // A number already entered belongs to somebody; don't put a name to it.
  const phoneFits = !mission.localEmsDispatchPhone || mission.localEmsDispatchPhone === town.localEmsDispatchPhone;
  if (!mission.localEmsName && town.localEmsName && phoneFits) fill.localEmsName = town.localEmsName;
  if (!mission.localEmsDispatchPhone && town.localEmsDispatchPhone && (!mission.localEmsName || town.localEmsName)) {
    fill.localEmsDispatchPhone = town.localEmsDispatchPhone;
  }
  return fill;
}

/**
 * What to save for a town from the agency entered on a mission there. Fills
 * in what the town lacks; only replaces what it has if `mayReplace`. An
 * agency without a name isn't worth keeping, and nothing is ever cleared.
 */
export function emsToLearn(town: LocalEms, entered: LocalEms, mayReplace: boolean): Partial<LocalEms> {
  const { localEmsName, localEmsDispatchPhone } = entered;
  if (!localEmsName) return {};
  if (sameName(town.localEmsName, localEmsName)) {
    const newPhone = localEmsDispatchPhone && localEmsDispatchPhone !== town.localEmsDispatchPhone;
    return newPhone && (!town.localEmsDispatchPhone || mayReplace) ? { localEmsDispatchPhone } : {};
  }
  const vacant =
    !town.localEmsName && (!town.localEmsDispatchPhone || town.localEmsDispatchPhone === localEmsDispatchPhone);
  return vacant || mayReplace ? { localEmsName, localEmsDispatchPhone } : {};
}
