import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { byName, MISSION_SORTS, missionSort, type MissionSort } from "@/lib/mission-sort";
import { resetDatabase } from "./helpers/data";

const names = async (sort: MissionSort) =>
  (await db.mission.findMany({ orderBy: MISSION_SORTS[sort].orderBy })).map((m) => m.name);

describe("sorting missions", () => {
  beforeEach(async () => {
    await resetDatabase();
    const missions: [string, string | null, string][] = [
      ["old", "2030-01-01", "2030-05-03"],
      ["undated", null, "2030-05-04"],
      ["new", "2030-03-01", "2030-05-01"],
      ["middle", "2030-02-01", "2030-05-02"],
    ];
    for (const [name, goTime, updatedAt] of missions)
      await db.mission.create({ data: { name, goTime: goTime && new Date(goTime), updatedAt: new Date(updatedAt) } });
  });

  it("orders by go-time, with undated missions last both ways", async () => {
    expect(await names("latest")).toEqual(["new", "middle", "old", "undated"]);
    expect(await names("earliest")).toEqual(["old", "middle", "new", "undated"]);
  });

  it("orders by last change", async () => {
    expect(await names("updated")).toEqual(["undated", "old", "middle", "new"]);
  });

  it("orders names without regard to case, and numbers by value", () => {
    const list = ["Op 10", "bravo", "Op 2", "Alpha"].map((name) => ({ name }));
    expect(list.sort(byName).map((m) => m.name)).toEqual(["Alpha", "bravo", "Op 2", "Op 10"]);
  });

  it("puts finished missions most recent first unless another sort is chosen", () => {
    expect(missionSort(undefined, "COMPLETE")).toBe("latest");
    expect(missionSort(undefined, "CANCELLED")).toBe("latest");
    expect(missionSort(undefined, "OPEN")).toBe("earliest");
    expect(missionSort("name", "COMPLETE")).toBe("name");
    expect(missionSort("toString", "COMPLETE")).toBe("latest");
    expect(missionSort(["name"], "COMPLETE")).toBe("latest");
  });
});
