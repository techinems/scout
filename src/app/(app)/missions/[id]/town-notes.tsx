"use client";

import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import { IconNote, IconPlus } from "@/components/icons";
import { hasEms, townKey, townOf, type LocalEms, type Town, type TownRecord } from "@/lib/municipality";
import { lookUpTown } from "@/app/(app)/municipalities/actions";
import { NoteForm } from "@/app/(app)/municipalities/forms";
import { fillTownEms } from "../actions";

function Notes({ notes }: { notes: TownRecord["notes"] }) {
  return (
    <ul className="space-y-2">
      {notes.map((n) => (
        <li key={n.id} className="text-sm whitespace-pre-wrap">
          {n.text}
        </li>
      ))}
    </ul>
  );
}

export function EmsLines({ ems }: { ems: LocalEms }) {
  const line = (name: string, phone: string) => [name, phone].filter(Boolean).join(" · ");
  const service = line(ems.localEmsName, ems.localEmsDispatchPhone);
  const contact = line(ems.localEmsPocName, ems.localEmsPocPhone);
  return (
    <div className="text-[13px] text-ink-muted">
      {service && <p>Local EMS: {service}</p>}
      {contact && <p>Contact: {contact}</p>}
    </div>
  );
}

/** Under the target address while it is being entered. */
export function TownPreview({ address }: { address: string }) {
  const town = townOf(address);
  const key = town ? townKey(town) : null;
  const [found, setFound] = useState<{ key: string; record: TownRecord | null } | null>(null);

  useEffect(() => {
    if (!key || found?.key === key) return;
    let current = true;
    const timer = setTimeout(async () => {
      const record = await lookUpTown(address).catch(() => null);
      if (current) setFound({ key, record });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, address, found?.key]);

  const record = found && found.key === key ? found.record : null;
  if (!record || (record.notes.length === 0 && !hasEms(record.ems))) return null;
  return (
    <div className="space-y-2 rounded-(--radius-control) border border-info/40 bg-surface-2 px-3 py-2.5" role="status">
      <p className="kicker">
        Notes for {record.name}, {record.state}
      </p>
      <Notes notes={record.notes} />
      <EmsLines ems={record.ems} />
    </div>
  );
}

/** What's known about the target's town, on the mission page. */
export function TownNotesCard({
  missionId,
  town,
  record,
  canAddNotes,
  canFillEms,
}: {
  missionId: string;
  town: Town;
  record: TownRecord | null;
  canAddNotes: boolean;
  /** The town has details the mission is missing, and this user may add them. */
  canFillEms: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const notes = record?.notes ?? [];

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-1.5">
            <IconNote className="size-3.5" /> {town.name}, {town.state}
          </span>
        }
        action={
          canAddNotes && (
            <Modal title={`Add a note for ${town.name}`} trigger={<Button variant="ghost" size="sm"><IconPlus /> Note</Button>}>
              <NoteForm town={town} />
            </Modal>
          )
        }
      />
      <div className="space-y-3 px-4 py-3">
        {notes.length > 0 ? (
          <Notes notes={notes} />
        ) : (
          <p className="text-[13px] text-ink-faint">No notes for this town yet.</p>
        )}
        {record && hasEms(record.ems) && (
          <div className="flex flex-wrap items-center gap-3 border-t border-edge pt-3">
            <div className="min-w-0 flex-1">
              <EmsLines ems={record.ems} />
            </div>
            {canFillEms && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const res = await fillTownEms(missionId);
                    setError(res.ok ? null : res.error);
                  })
                }
              >
                {pending ? "Adding…" : "Use for this mission"}
              </Button>
            )}
          </div>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </Card>
  );
}
