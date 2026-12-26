"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/field";
import { useModal } from "@/components/ui/modal";
import { mergePersonnel } from "./actions";

export type MergeTarget = { id: string; name: string; detail: string };

/** For someone who is on the roster twice: pick the entry that stays. */
export function MergeForm({ id, name, targets }: { id: string; name: string; targets: MergeTarget[] }) {
  const { close } = useModal();
  const [keepId, setKeepId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const keep = targets.find((t) => t.id === keepId);

  const merge = () =>
    startTransition(async () => {
      const res = await mergePersonnel(id, keepId);
      if (res.ok) close();
      else setError(res.error);
    });

  return (
    <div className="space-y-4 text-left whitespace-normal">
      <Field label="Entry to keep" htmlFor={`merge-${id}`}>
        <Select id={`merge-${id}`} value={keepId} onChange={(e) => setKeepId(e.target.value)}>
          <option value="" disabled>
            Choose the same person&rsquo;s other entry
          </option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.detail})
            </option>
          ))}
        </Select>
      </Field>

      {keep && (
        <div className="space-y-1.5 text-[13px] text-ink-muted">
          <p>
            Keeping <span className="font-medium text-ink">{keep.name}</span> ({keep.detail}).
          </p>
          <p>
            {`Missions and medical director assignments move to it, and it takes any details it’s missing. This entry for ${name} is then deleted. This can’t be undone.`}
          </p>
        </div>
      )}

      {error && <p className="text-[13px] text-danger">{error}</p>}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button onClick={merge} disabled={pending || !keep}>
          {pending ? "Merging…" : "Merge entries"}
        </Button>
      </div>
    </div>
  );
}
