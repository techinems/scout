"use client";

import { useTransition } from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { IconTrash } from "@/components/icons";
import { deletePersonnel, setPersonnelActive } from "./actions";
import { MergeForm, type MergeTarget } from "./merge-form";
import { PersonnelForm, type PersonnelFormData } from "./personnel-form";

export function PersonnelRowActions({
  person,
  agencies,
  mergeTargets,
}: {
  person: PersonnelFormData & { isActive: boolean };
  agencies: string[];
  /** Entries this one can be merged into. Empty if it has a login account. */
  mergeTargets: MergeTarget[];
}) {
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap">
      <Modal title="Edit personnel" trigger={<Button variant="ghost" size="sm">Edit</Button>}>
        <PersonnelForm initial={person} agencies={agencies} />
      </Modal>
      {mergeTargets.length > 0 && (
        <Modal title={`Merge ${person.name}`} trigger={<Button variant="ghost" size="sm">Merge</Button>}>
          <MergeForm id={person.id} name={person.name} targets={mergeTargets} />
        </Modal>
      )}
      {!person.managed && (
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => startTransition(async () => { await setPersonnelActive(person.id, !person.isActive); })}
          >
            {person.isActive ? "Deactivate" : "Reactivate"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            className="!text-ink-faint hover:!text-danger"
            onClick={() => {
              if (confirm(`Delete "${person.name}"? Mission assignments will be removed too.`)) {
                startTransition(async () => { await deletePersonnel(person.id); });
              }
            }}
            aria-label="Delete personnel"
          >
            <IconTrash />
          </Button>
        </>
      )}
    </div>
  );
}
