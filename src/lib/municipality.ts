/**
 * Towns, as read from an address. Pure, so the target address form can tell
 * which town is being typed without asking the server.
 */
export type Town = { name: string; state: string };

export type LocalEms = {
  localEmsName: string;
  localEmsDispatchPhone: string;
  localEmsPocName: string;
  localEmsPocPhone: string;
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

/**
 * What a town's details would add to a mission's Local EMS. Nothing already
 * entered changes, and a phone number is only used with the name it belongs
 * to, so a mission's own contact never gets the town's contact's number.
 */
export function emsToFill(mission: LocalEms, town: LocalEms): Partial<LocalEms> {
  const fill: Partial<LocalEms> = {};
  const pair = (name: "localEmsName" | "localEmsPocName", phone: "localEmsDispatchPhone" | "localEmsPocPhone") => {
    const same = !mission[name] || !town[name] || mission[name].toLowerCase() === town[name].toLowerCase();
    if (!same) return;
    // A number already entered belongs to somebody; don't put a name to it.
    if (!mission[name] && town[name] && (!mission[phone] || mission[phone] === town[phone])) fill[name] = town[name];
    if (!mission[phone] && town[phone] && (!mission[name] || town[name])) fill[phone] = town[phone];
  };
  pair("localEmsName", "localEmsDispatchPhone");
  pair("localEmsPocName", "localEmsPocPhone");
  return fill;
}
