"use client";

import { useActionState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { useModal } from "@/components/ui/modal";
import { PhoneInput } from "@/components/phone-input";
import type { ActionResult } from "@/app/(app)/facilities/actions";
import { savePersonnel } from "./actions";

export type PersonnelFormData = {
  id: string;
  name: string;
  callsign: string;
  title: string;
  agency: string;
  phone: string;
  email: string;
  /** Userman writes name, phone and email; they are read-only here. */
  managed: boolean;
};

export function PersonnelForm({ initial, agencies }: { initial?: PersonnelFormData; agencies: string[] }) {
  // Keep a stored agency selectable even if it was later removed from the
  // list, or never set (as on entries Userman creates).
  const agencyOptions =
    initial && !agencies.includes(initial.agency) ? [...agencies, initial.agency] : agencies;
  const managed = initial?.managed ?? false;
  const { close } = useModal();
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(savePersonnel, null);

  useEffect(() => {
    if (state?.ok) close();
  }, [state, close]);

  return (
    <form action={formAction} className="space-y-4">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      {managed && (
        <p className="text-left text-[12px] whitespace-normal text-ink-faint">
          Managed in Userman. Name, phone and email are changed there; callsign, title and agency are changed here.
        </p>
      )}

      <div className="grid grid-cols-[1fr_110px] gap-3">
        <Field label="Name">
          <Input name="name" defaultValue={initial?.name} placeholder="Jordan Reyes" required disabled={managed} />
        </Field>
        <Field label="Callsign">
          <Input name="callsign" defaultValue={initial?.callsign} placeholder="MED-3" className="data" />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Title">
          <Input name="title" defaultValue={initial?.title} placeholder="Paramedic" />
        </Field>
        <Field label="Agency">
          <Select name="agency" defaultValue={initial?.agency ?? agencyOptions[0]}>
            {agencyOptions.map((a) => (
              <option key={a} value={a}>
                {a || "—"}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Phone">
          <PhoneInput name="phone" defaultValue={initial?.phone} disabled={managed} />
        </Field>
        <Field label="Email">
          <Input
            name="email"
            type="email"
            defaultValue={initial?.email}
            placeholder="jreyes@example.org"
            disabled={managed}
          />
        </Field>
      </div>

      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : initial ? "Save changes" : "Add personnel"}
        </Button>
      </div>
    </form>
  );
}
