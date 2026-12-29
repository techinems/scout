"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/field";
import { MISSION_SORTS, type MissionSort } from "@/lib/mission-sort";

export function SortSelect({ filter, sort }: { filter: string; sort: MissionSort }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(sort);
  return (
    <label className="flex w-full items-center gap-2.5 sm:w-auto">
      <span className="kicker">Sort</span>
      <Select
        className="sm:w-48"
        value={shown}
        onChange={(e) => {
          const next = e.target.value as MissionSort;
          startTransition(() => {
            setShown(next);
            router.replace(`/missions?${new URLSearchParams({ f: filter, sort: next })}`, { scroll: false });
          });
        }}
      >
        {Object.entries(MISSION_SORTS).map(([id, { label }]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </Select>
    </label>
  );
}
