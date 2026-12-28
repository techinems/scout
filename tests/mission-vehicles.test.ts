import { beforeEach, describe, expect, it } from "vitest";
import { addMissionVehicle, deleteCrew, removeMissionVehicle, saveCrew } from "@/app/(app)/missions/actions";
import { db } from "@/lib/db";
import { createUser, resetDatabase, signInAs } from "./helpers/data";

beforeEach(async () => {
  await resetDatabase();
  await createUser({ sub: "boss", email: "boss@example.org", roles: ["administrator"] });
  await signInAs({ sub: "boss", email: "boss@example.org" });
  await db.mission.create({ data: { id: "m", name: "Mission" } });
  await db.vehicle.create({ data: { id: "v", designator: "M-1" } });
});

const crews = () => db.missionCrew.findMany({ where: { missionId: "m" }, orderBy: { id: "asc" } });
const rename = (id: string, name: string, vehicleId = "v") => {
  const data = new FormData();
  for (const [k, v] of Object.entries({ id, missionId: "m", name, vehicleId })) data.set(k, v);
  return saveCrew(null, data);
};

describe("adding a vehicle to a mission", () => {
  it("adds a crew named after it, once", async () => {
    const results = await Promise.all([addMissionVehicle("m", "v"), addMissionVehicle("m", "v")]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(await crews()).toMatchObject([{ name: "M-1", vehicleId: "v" }]);
  });

  it("leaves the crew to be renamed or removed", async () => {
    await addMissionVehicle("m", "v");
    const [crew] = await crews();
    expect(await rename(crew.id, "Alpha")).toEqual({ ok: true });
    await addMissionVehicle("m", "v");
    expect(await crews()).toMatchObject([{ id: crew.id, name: "Alpha", vehicleId: "v" }]);

    expect(await deleteCrew("m", crew.id)).toEqual({ ok: true });
    await addMissionVehicle("m", "v");
    expect(await crews()).toEqual([]);
    expect(await db.missionVehicle.count()).toBe(1);
  });

  it("picks its crew back up when it is removed and added again", async () => {
    await addMissionVehicle("m", "v");
    const [crew] = await crews();
    await removeMissionVehicle("m", "v");
    expect(await crews()).toMatchObject([{ id: crew.id, vehicleId: null }]);
    await addMissionVehicle("m", "v");
    expect(await crews()).toMatchObject([{ id: crew.id, name: "M-1", vehicleId: "v" }]);
  });

  it("doesn't take over another vehicle's crew", async () => {
    await db.vehicle.create({ data: { id: "w", designator: "M-2" } });
    await addMissionVehicle("m", "v");
    await rename((await crews())[0].id, "M-2");
    await addMissionVehicle("m", "w");
    expect(await crews()).toMatchObject([
      { name: "M-2", vehicleId: "v" },
      { name: "M-2", vehicleId: "w" },
    ]);
  });

  it("does nothing for an unknown vehicle or without permission", async () => {
    expect(await addMissionVehicle("m", "gone")).toMatchObject({ ok: false });
    await createUser({ sub: "viewer", email: "viewer@example.org", roles: ["observer"] });
    await signInAs({ sub: "viewer", email: "viewer@example.org" });
    expect(await addMissionVehicle("m", "v")).toMatchObject({ ok: false });
    expect(await crews()).toEqual([]);
  });
});
