import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateFacilityPlan } from "@/app/(app)/missions/[id]/facility-actions";
import { db } from "@/lib/db";
import { MEDPLAN_TEMPLATE_KEY } from "@/lib/medplan/default-template";
import { createUser, resetDatabase, signInAs } from "./helpers/data";

type Body = { destinations: unknown[]; departureTime: string };
/** Destinations asked for in each call to the Routes API. */
let calls: number[];
let minutes: number;
let element: (index: number) => object;

const GO = new Date("2030-06-01T10:00:00Z");

beforeEach(async () => {
  calls = [];
  minutes = 10;
  element = () => ({ condition: "ROUTE_EXISTS", duration: `${minutes * 60}s`, distanceMeters: 8000 });
  vi.stubEnv("GOOGLE_MAPS_API_KEY", "test-key");
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const { destinations } = JSON.parse(init.body) as Body;
    calls.push(destinations.length);
    return Response.json(destinations.map((_, i) => ({ originIndex: 0, destinationIndex: i, ...element(i) })));
  });

  await resetDatabase();
  await createUser({ sub: "boss", email: "boss@example.org", roles: ["administrator"] });
  await signInAs({ sub: "boss", email: "boss@example.org" });
  await db.appSetting.create({
    data: { key: MEDPLAN_TEMPLATE_KEY, value: "{{comms}} {{#facilities}}{{name}} {{eta}};{{/facilities}} {{localEmsStagingEta}}" },
  });
  await db.facilityCategory.create({ data: { id: "c", slug: "hospital", name: "Hospital", noteLabel: "HOSPITAL" } });
  await facility("Near", 42.2);
  await facility("Far", 42.5);
  await db.mission.create({
    data: {
      id: "m",
      name: "M",
      goTime: GO,
      localEmsStagingLat: 42.01,
      localEmsStagingLng: -71,
      locations: { create: { id: "t", kind: "TARGET", address: "1 Elm St", lat: 42, lng: -71 } },
    },
  });
});

const facility = (name: string, lat: number) =>
  db.facility.create({ data: { name, categoryId: "c", address: "x", lat, lng: -71 } });
const change = (data: object) => db.mission.update({ where: { id: "m" }, data });
const moveTarget = (lat: number) => db.missionLocation.update({ where: { id: "t" }, data: { lat } });
const later = (min: number) => new Date(GO.getTime() + min * 60_000);
async function generate(freshTimes = false) {
  calls = [];
  const res = await generateFacilityPlan("m", [], freshTimes);
  if (!res.ok) throw new Error(res.error);
  return res.content;
}

describe("regenerating a med plan", () => {
  it("makes no calls when only other details changed, and keeps the times", async () => {
    await generate();
    expect(calls).toEqual([2, 1]);
    minutes = 99;
    await change({ comms: "STOP1" });
    expect(await generate()).toMatch(/^STOP1 (Near|Far) 10 min .*10 min .* to TGT/);
    expect(calls).toEqual([]);
  });

  it("asks again on request, and keeps those times from then on", async () => {
    await generate();
    minutes = 25;
    expect(await generate(true)).toContain("25 min");
    expect(calls).toEqual([2, 1]);
    minutes = 99;
    expect(await generate()).toContain("25 min");
    expect(calls).toEqual([]);
  });

  it("lets small changes through without letting them add up", async () => {
    await generate();
    await moveTarget(42.003); // ~330 m
    await change({ goTime: later(20), localEmsStagingLat: 42.012 });
    await generate();
    expect(calls).toEqual([]);
    await moveTarget(42.006);
    await generate();
    expect(calls).toEqual([2, 1]);

    await change({ goTime: later(40) });
    await generate();
    expect(calls).toEqual([]);
    await change({ goTime: later(60) });
    await generate();
    expect(calls).toEqual([2, 1]);
  });

  it("asks again when a go-time is set or cleared, but not while there is none", async () => {
    await change({ goTime: null });
    await generate();
    await generate();
    expect(calls).toEqual([]);
    await change({ goTime: GO });
    await generate();
    expect(calls).toEqual([2, 1]);
    await change({ goTime: null });
    await generate();
    expect(calls).toEqual([2, 1]);
  });

  it("only asks about what is new", async () => {
    await generate();
    minutes = 5;
    await facility("New", 42.1);
    expect(await generate()).toContain("New 5 min");
    expect(calls).toEqual([1]);
    await change({ localEmsStagingLat: 42.05 });
    await generate();
    expect(calls).toEqual([1]);
    await generate();
    expect(calls).toEqual([]);
  });

  it("remembers that there is no route, but retries a failure", async () => {
    element = () => ({ condition: "ROUTE_NOT_FOUND" });
    await generate();
    await generate();
    expect(calls).toEqual([]);

    await change({ goTime: later(120) });
    element = (i) => (i === 0 ? { status: { code: 13 } } : { condition: "ROUTE_EXISTS", duration: "600s", distanceMeters: 1 });
    await generate();
    element = () => ({ condition: "ROUTE_EXISTS", duration: "600s", distanceMeters: 1 });
    await generate();
    expect(calls).toEqual([1, 1]);
    await generate();
    expect(calls).toEqual([]);
  });

  it("routes for real once a key is configured", async () => {
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "");
    expect(await generate()).toContain("direct");
    expect(calls).toEqual([]);
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "test-key");
    expect(await generate()).toContain("10 min");
    expect(calls).toEqual([2, 1]);
  });
});
