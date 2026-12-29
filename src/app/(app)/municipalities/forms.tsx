"use client";

import { useActionState, useEffect, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Modal, useModal } from "@/components/ui/modal";
import { PhoneInput } from "@/components/phone-input";
import { IconTrash } from "@/components/icons";
import type { Town, TownRecord } from "@/lib/municipality";
import type { ActionResult } from "@/app/(app)/facilities/actions";
import { deleteMunicipality, deleteMunicipalityNote, saveMunicipality, saveMunicipalityNote } from "./actions";

const NOTE_HINT = "Radio channels, access, staging spots, hazards…";

function useSaveForm(action: (prev: ActionResult | null, data: FormData) => Promise<ActionResult>) {
  const { close } = useModal();
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action, null);
  useEffect(() => {
    if (state?.ok) close();
  }, [state, close]);
  return { close, formAction, pending, error: state && !state.ok ? state.error : null };
}

function FormButtons({ pending, label, onCancel }: { pending: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : label}
      </Button>
    </div>
  );
}

export function MunicipalityForm({ initial }: { initial?: TownRecord }) {
  const { close, formAction, pending, error } = useSaveForm(saveMunicipality);
  return (
    <form action={formAction} className="space-y-4">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      <div className="grid grid-cols-[1fr_80px] gap-3">
        <Field label="Town or city" htmlFor="town-name">
          <Input id="town-name" name="name" defaultValue={initial?.name} placeholder="Springfield" required />
        </Field>
        <Field label="State" htmlFor="town-state">
          <Input
            id="town-state"
            name="state"
            defaultValue={initial?.state}
            placeholder="MA"
            maxLength={2}
            required
            className="data uppercase"
          />
        </Field>
      </div>
      <p className="text-[12px] text-ink-faint">
        Write the town the way it appears in addresses there, so targets in it are recognized.
      </p>
      {!initial && (
        <Field label="Note" htmlFor="town-note">
          <Textarea id="town-note" name="note" placeholder={NOTE_HINT} />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Local EMS service">
          <Input name="localEmsName" defaultValue={initial?.ems.localEmsName} placeholder="Springfield EMS" />
        </Field>
        <Field label="Dispatch phone">
          <PhoneInput name="localEmsDispatchPhone" defaultValue={initial?.ems.localEmsDispatchPhone} />
        </Field>
        <Field label="Contact">
          <Input name="localEmsPocName" defaultValue={initial?.ems.localEmsPocName} placeholder="Deputy Chief Smith" />
        </Field>
        <Field label="Contact phone">
          <PhoneInput name="localEmsPocPhone" defaultValue={initial?.ems.localEmsPocPhone} placeholder="(555) 555-0101" />
        </Field>
      </div>
      {error && <p className="text-[13px] text-danger">{error}</p>}
      <FormButtons pending={pending} label={initial ? "Save changes" : "Add municipality"} onCancel={close} />
    </form>
  );
}

/** Add a note to a town, or edit one. */
export function NoteForm({ town, note }: { town: Town; note?: { id: string; text: string } }) {
  const { close, formAction, pending, error } = useSaveForm(saveMunicipalityNote);
  return (
    <form action={formAction} className="space-y-4">
      {note && <input type="hidden" name="id" value={note.id} />}
      <input type="hidden" name="name" value={town.name} />
      <input type="hidden" name="state" value={town.state} />
      <Field label="Note" htmlFor="note-text">
        <Textarea id="note-text" name="text" defaultValue={note?.text} placeholder={NOTE_HINT} required />
      </Field>
      {error && <p className="text-[13px] text-danger">{error}</p>}
      <FormButtons pending={pending} label={note ? "Save note" : "Add note"} onCancel={close} />
    </form>
  );
}

function DeleteButton({ label, question, action }: { label: string; question: string; action: () => Promise<unknown> }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      className="!text-ink-faint hover:!text-danger"
      aria-label={label}
      onClick={() => {
        if (confirm(question)) startTransition(async () => { await action(); });
      }}
    >
      <IconTrash />
    </Button>
  );
}

export function MunicipalityActions({ record }: { record: TownRecord }) {
  return (
    <div className="flex items-center gap-1">
      <Modal title={`Add a note for ${record.name}`} trigger={<Button variant="ghost" size="sm">Add note</Button>}>
        <NoteForm town={record} />
      </Modal>
      <Modal title="Edit municipality" trigger={<Button variant="ghost" size="sm">Edit</Button>}>
        <MunicipalityForm initial={record} />
      </Modal>
      <DeleteButton
        label={`Delete ${record.name}`}
        question={`Delete ${record.name}, ${record.state} and all its notes?`}
        action={() => deleteMunicipality(record.id)}
      />
    </div>
  );
}

export function NoteActions({ town, note }: { town: Town; note: { id: string; text: string } }) {
  return (
    <div className="flex shrink-0 items-center">
      <Modal title="Edit note" trigger={<Button variant="ghost" size="sm">Edit</Button>}>
        <NoteForm town={town} note={note} />
      </Modal>
      <DeleteButton label="Delete note" question="Delete this note?" action={() => deleteMunicipalityNote(note.id)} />
    </div>
  );
}
