/**
 * Dummy mission data for validating and previewing med plan templates.
 * Facilities go through the same picking code as real plans, so
 * {{#facilities}} and {{#facility.<category>}} both behave as they would.
 *
 * Pure (no DB / config access) so the editor can render previews in the browser.
 */
import { facilityContext, type Candidate, type PlanSnapshot } from "./plan";
import type { TemplateContext } from "./template";

const facility = (c: Partial<Candidate> & Pick<Candidate, "id" | "name" | "categorySlug">): Candidate => ({
  extras: "",
  address: "",
  phone: "",
  eta: "",
  etaShort: "",
  air: "",
  airMin: "",
  ...c,
});

const SAMPLE_SNAPSHOT: PlanSnapshot = {
  version: 1,
  context: {},
  lz: {
    label: "LZ Alpha",
    name: "LZ Alpha",
    address: "Sampletown HS football field",
    coords: "42°15.774'N 071°48.006'W",
  },
  categories: [
    {
      id: "trauma",
      slug: "trauma-center",
      name: "Trauma Center",
      label: "TRAUMA",
      isAero: false,
      candidates: [
        facility({
          id: "smc",
          name: "Sample Medical Center",
          categorySlug: "trauma-center",
          extras: "Lvl I, helipad",
          address: "1 Hospital Way, Sampletown, MA",
          phone: "(555) 555-0100",
          eta: "14 min / 6.2 mi",
          etaShort: "14 min",
        }),
      ],
    },
    {
      id: "hospital",
      slug: "hospital",
      name: "Hospital",
      label: "HOSPITAL",
      isAero: false,
      candidates: [
        facility({
          id: "scmh",
          name: "Sampletown Community Hospital",
          categorySlug: "hospital",
          address: "200 Elm St, Sampletown, MA",
          phone: "(555) 555-0110",
          eta: "6 min / 2.1 mi",
          etaShort: "6 min",
        }),
      ],
    },
    {
      id: "aero",
      slug: "aeromedical",
      name: "Aeromedical Base",
      label: "AIR",
      isAero: true,
      candidates: [
        facility({
          id: "flight",
          name: "Sample MedFlight — North Base",
          categorySlug: "aeromedical",
          phone: "(555) 555-0120",
          eta: "38 min / 29.0 mi",
          etaShort: "38 min",
          air: "~24 min (10 launch + 11 flight @ 130 kt + 3 land) to LZ",
          airMin: "24 min",
        }),
      ],
    },
    {
      id: "vet",
      slug: "veterinary",
      name: "Veterinary Hospital",
      label: "VET (K9)",
      isAero: false,
      candidates: [
        facility({
          id: "vet",
          name: "Sampletown Animal Emergency",
          categorySlug: "veterinary",
          address: "55 Kennel Rd, Sampletown, MA",
          phone: "(555) 555-0130",
          eta: "11 min / 5.4 mi",
          etaShort: "11 min",
        }),
      ],
    },
    {
      id: "burn",
      slug: "burn-center",
      name: "Burn Center",
      label: "BURN",
      isAero: false,
      candidates: [
        facility({
          id: "burn",
          name: "Regional Burn Institute",
          categorySlug: "burn-center",
          address: "9 Harbor Blvd, Bigcity, MA",
          phone: "(555) 555-0140",
          eta: "52 min / 41.3 mi",
          etaShort: "52 min",
        }),
      ],
    },
  ],
};

export const SAMPLE_CONTEXT: TemplateContext = {
  missionName: "Sample Mission",
  missionTown: "Sampletown",
  planTitle: "Sampletown",
  goDate: "30 Jul 26",
  goTime: "Thu, Jul 30, 06:00 ET",
  crewNames: "Alpha/Bravo",
  crewSummary: "Sample/Doe",
  hasMedcon: true,
  medcon: [
    { name: "Dr. Sample", phone: "(555) 555-0197" },
    { name: "Dr. Example", phone: "(555) 555-0198" },
  ],
  targetAddress: "123 Main St, Sampletown, MA",
  comms: "STOP1e\nSOPS3",
  townNotes: "Police and fire share channel 3\nHigh school field has overhead wires on the north side",
  trafficNote: "drive from TGT @ go-time",
  generatedAt: "Jul 28, 2026, 09:00 ET",
  generatedBy: "Sample User",
  hasLocations: true,
  locations: [
    { kindLabel: "MEET", label: "", address: "40 Depot Sq, Sampletown, MA", notes: "", ddm: "" },
    { kindLabel: "TGT", label: "", address: "123 Main St, Sampletown, MA", notes: "", ddm: "" },
    {
      kindLabel: "LZ",
      label: "LZ Alpha",
      address: "Sampletown HS football field",
      notes: "",
      ddm: "42°15.774'N 071°48.006'W",
    },
  ],
  hasCrews: true,
  crews: [
    { name: "Alpha", vehicle: "M-1", members: "A. Sample [M1] (Medic), B. Doe (Crew lead)" },
  ],
  unassigned: "",
  looseVehicles: "",
  hasLocalEms: true,
  localEmsName: "Sampletown EMS",
  localEmsDispatchPhone: "(555) 555-0199",
  localEmsPocName: "Chief Sample",
  localEmsPocPhone: "(555) 555-0198",
  localEmsStaging: "Station 2 — 10 Fire Rd, Sampletown, MA",
  localEmsStagingName: "Station 2",
  localEmsStagingAddress: "10 Fire Rd, Sampletown, MA",
  localEmsStagingEta: "6 min / 2.1 mi to TGT",
  localEmsStagingEtaShort: "6 min",
  ...facilityContext(SAMPLE_SNAPSHOT, {}),
};
