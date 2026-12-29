import type { Metadata } from "next";
import { requirePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { IconPlus } from "@/components/icons";
import { hasEms } from "@/lib/municipality";
import { TOWN_INCLUDE, toTownRecord } from "@/lib/municipality-store";
import { EmsLines } from "@/app/(app)/missions/[id]/town-notes";
import { MunicipalityActions, MunicipalityForm, NoteActions } from "./forms";

export const metadata: Metadata = { title: "Municipalities" };

export default async function MunicipalitiesPage() {
  const user = await requirePermission("mission.view");
  const canEdit = user.permissions.has("municipality.edit");
  const towns = (
    await db.municipality.findMany({ orderBy: [{ name: "asc" }, { state: "asc" }], include: TOWN_INCLUDE })
  ).map(toTownRecord);

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-4">
        <div>
          <p className="kicker">Local knowledge</p>
          <h1 className="mt-1 text-2xl font-semibold">Municipalities</h1>
        </div>
        {canEdit && (
          <Modal
            title="Add municipality"
            trigger={
              <Button>
                <IconPlus /> Add town
              </Button>
            }
          >
            <MunicipalityForm />
          </Modal>
        )}
      </header>

      {towns.length === 0 ? (
        <p className="rounded-(--radius-card) border border-dashed border-edge px-4 py-10 text-center text-sm text-ink-faint">
          No municipalities yet. Notes saved for a town appear when a mission’s target is in it.
        </p>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {towns.map((t) => (
            <section key={t.id} className="rounded-(--radius-card) border border-edge bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-4 py-2.5">
                <h2 className="font-semibold">
                  {t.name}, {t.state}
                </h2>
                {canEdit && <MunicipalityActions record={t} />}
              </div>
              {hasEms(t.ems) && (
                <div className="border-b border-edge px-4 py-2.5">
                  <EmsLines ems={t.ems} />
                </div>
              )}
              {t.notes.length === 0 ? (
                <p className="px-4 py-3 text-[13px] text-ink-faint">No notes yet.</p>
              ) : (
                <ul className="divide-y divide-edge/60">
                  {t.notes.map((n) => (
                    <li key={n.id} className="flex items-start gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm whitespace-pre-wrap">{n.text}</p>
                        {n.by && <p className="mt-0.5 text-[11px] text-ink-faint">{n.by}</p>}
                      </div>
                      {canEdit && <NoteActions town={t} note={n} />}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
