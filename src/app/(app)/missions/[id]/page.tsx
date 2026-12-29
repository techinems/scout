import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { appConfig } from "@/lib/app-config";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import { IconClock, IconPin, IconPlus, IconUsers } from "@/components/icons";
import { MISSION_STATUS_LABEL, MISSION_STATUS_TONE } from "@/lib/mission-status";
import { formatClock, formatDateTime, formatGoTime, timezoneLong, toDatetimeLocalValue } from "@/lib/format";
import { CrewStatusButton } from "./crew-status";
import { LOCATION_KIND_LABEL, LOCATION_KIND_TONE } from "./location-kind";
import {
  AssignmentForm,
  AssignmentRemove,
  CrewDelete,
  CrewForm,
  LocationForm,
  LocationRowActions,
  MissionBasicsForm,
  MedicalDirectorPicker,
  MedicalDirectorRemove,
  MissionVehiclePicker,
  MissionVehicleRemove,
} from "./mission-forms";
import { isMedconText } from "@/lib/medcon";
import { displayAddress } from "@/lib/address";
import { FacilityPlan } from "./facility-plan";
import {
  buildPicker,
  inputsKey,
  parseChoices,
  parseSnapshot,
  planInputs,
  type PlanInputs,
} from "@/lib/medplan/plan";
import { currentTemplateVersion } from "@/lib/medplan/load-template";
import { emsToFill, hasEms, townOf } from "@/lib/municipality";
import { townAt } from "@/lib/municipality-store";
import { loadPlanFields } from "@/lib/medplan/plan-fields";
import { parseRoutes } from "@/lib/medplan/plan-routes";
import { LocalEmsCard } from "./local-ems";
import { TownNotesCard } from "./town-notes";

export const metadata: Metadata = { title: "Mission" };

export default async function MissionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("mission.view");
  const canEdit = user.permissions.has("mission.edit");
  const { id } = await params;

  const mission = await db.mission.findUnique({
    where: { id },
    include: {
      locations: { orderBy: [{ kind: "asc" }, { sortOrder: "asc" }] },
      crews: {
        // Ids grow over time, so a renamed crew keeps its place.
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: {
          vehicle: true,
          members: { include: { personnel: true } },
          statusEvents: { orderBy: { createdAt: "desc" }, take: 1, include: { statusType: true } },
        },
      },
      statusEvents: {
        orderBy: { createdAt: "desc" },
        take: 25,
        include: { statusType: true, crew: true, createdBy: true },
      },
      assignments: { include: { personnel: true, crew: true }, orderBy: { personnel: { name: "asc" } } },
      vehicles: { include: { vehicle: true } },
      medicalDirectors: { include: { personnel: true }, orderBy: { createdAt: "asc" } },
      notes: { orderBy: { generatedAt: "desc" }, take: 1 },
    },
  });
  if (!mission) notFound();

  const latestNote = mission.notes[0] ?? null;
  // Times in the plan are stale when the target, LZ, staging or go-time moved
  // after it was generated. Plans from before inputs were recorded compare
  // what they did record: the target and go-time.
  const recorded = latestNote?.params as
    | { inputs?: PlanInputs; origin?: { lat: number; lng: number }; departureTime?: string | null }
    | null
    | undefined;
  const nowInputs = planInputs(mission);
  const planOutdated = !latestNote
    ? false
    : recorded?.inputs
      ? inputsKey(recorded.inputs) !== inputsKey(nowInputs)
      : !recorded?.origin ||
        `${recorded.origin.lat.toFixed(6)},${recorded.origin.lng.toFixed(6)}` !== nowInputs.target ||
        (recorded.departureTime ?? null) !== nowInputs.goTime;
  const timesFetchedAt = latestNote ? parseRoutes(latestNote.params)?.fetchedAt : undefined;
  const planSnapshot = latestNote ? parseSnapshot(latestNote.params) : null;
  const planPicker = planSnapshot ? buildPicker(planSnapshot, parseChoices(mission.facilityChoices)) : null;
  const noteTemplateVersion = (latestNote?.params as { templateVersion?: string } | null)?.templateVersion;
  // Plans from before versions were recorded count as stale only if a custom template exists.
  const templateVersion = await currentTemplateVersion();
  const templateStale = latestNote
    ? noteTemplateVersion
      ? noteTemplateVersion !== templateVersion
      : templateVersion !== "default"
    : false;

  const [allPersonnel, allVehicles, statusTypes] = await Promise.all([
    db.personnel.findMany({ where: { isActive: true }, orderBy: { name: "asc" } }),
    db.vehicle.findMany({ where: { isActive: true }, orderBy: { designator: "asc" } }),
    db.crewStatusType.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  const canSetStatus = user.permissions.has("status.set");
  const statusTypeOptions = statusTypes.map((t) => ({
    id: t.id,
    name: t.name,
    shortCode: t.shortCode,
    color: t.color,
  }));

  const unassigned = mission.assignments.filter((a) => !a.crewId);
  const missionVehicleIds = new Set(mission.vehicles.map((v) => v.vehicleId));
  const availableVehicles = allVehicles.filter((v) => !missionVehicleIds.has(v.id));
  const missionVehicleOptions = mission.vehicles.map((mv) => ({
    id: mv.vehicle.id,
    designator: mv.vehicle.designator,
  }));
  const assignablePersonnel = allPersonnel.filter(
    (p) => !mission.assignments.some((a) => a.personnelId === p.id),
  );
  const directorIds = new Set(mission.medicalDirectors.map((d) => d.personnelId));
  const directorCandidates = allPersonnel
    .filter((p) => !directorIds.has(p.id))
    .map((p) => ({ id: p.id, name: p.name, callsign: p.callsign, title: p.title }));
  const crewOptions = mission.crews.map((c) => ({ id: c.id, name: c.name }));
  const target = mission.locations.find((l) => l.kind === "TARGET") ?? null;
  const mapsApiKey = process.env.GOOGLE_MAPS_BROWSER_KEY ?? process.env.GOOGLE_MAPS_API_KEY ?? null;
  const mapView = { ...appConfig.mapCenter, type: appConfig.mapType };
  const mapAnchor = target ? { lat: target.lat, lng: target.lng, label: "TGT" } : null;

  const canGenerate = user.permissions.has("note.generate");
  const canAddNotes = user.permissions.has("municipality.edit");
  const town = target ? townOf(target.address) : null;
  const [townRecord, planFields] = await Promise.all([
    target ? townAt(target.address) : null,
    canGenerate ? loadPlanFields(mission.id) : null,
  ]);
  const townHasContent = townRecord !== null && (townRecord.notes.length > 0 || hasEms(townRecord.ems));

  const localEms = {
    missionId: mission.id,
    localEmsName: mission.localEmsName,
    localEmsDispatchPhone: mission.localEmsDispatchPhone,
    localEmsPocName: mission.localEmsPocName,
    localEmsPocPhone: mission.localEmsPocPhone,
    stagingName: mission.localEmsStagingName,
    stagingAddress: mission.localEmsStagingAddress,
    stagingLat: mission.localEmsStagingLat,
    stagingLng: mission.localEmsStagingLng,
    // Replacing an agency that's already saved takes municipality.edit.
    savedFor: town && (canAddNotes || !townRecord || !hasEms(townRecord.ems)) ? (townRecord ?? town).name : null,
  };
  const directors = {
    suggested: directorCandidates.filter((p) => isMedconText(p.title)),
    others: directorCandidates.filter((p) => !isMedconText(p.title)),
  };
  const assignable = assignablePersonnel.map((p) => ({ id: p.id, name: p.name, callsign: p.callsign, title: p.title }));

  return (
    <div className="space-y-6">
      <header>
        <Link href="/missions" className="text-[12px] text-ink-faint hover:text-ink-muted">
          ← Missions
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{mission.name}</h1>
          <Badge tone={MISSION_STATUS_TONE[mission.status]}>{MISSION_STATUS_LABEL[mission.status]}</Badge>
          <span className="data flex items-center gap-1.5 text-[13px] text-ink-muted">
            <IconClock className="size-3.5" />
            {formatGoTime(mission.goTime)}
          </span>
          {canEdit && (
            <Modal title="Edit mission" trigger={<Button variant="outline" size="sm">Edit</Button>}>
              <MissionBasicsForm
                timezoneLabel={timezoneLong()}
                mission={{
                  id: mission.id,
                  name: mission.name,
                  status: mission.status,
                  goTimeLocal: toDatetimeLocalValue(mission.goTime),
                  briefing: mission.briefing,
                  comms: mission.comms,
                }}
              />
            </Modal>
          )}
        </div>
        {mission.briefing && (
          <p className="mt-3 max-w-3xl whitespace-pre-wrap text-sm text-ink-muted">{mission.briefing}</p>
        )}
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {/* Locations */}
          <Card>
            <CardHeader
              title={
                <span className="flex items-center gap-1.5">
                  <IconPin className="size-3.5" /> Locations
                </span>
              }
              action={
                canEdit && (
                  <Modal title="Add location" trigger={<Button variant="ghost" size="sm"><IconPlus /> Add</Button>}>
                    <LocationForm missionId={mission.id} mapsApiKey={mapsApiKey} mapView={mapView} anchor={mapAnchor} />
                  </Modal>
                )
              }
            />
            {mission.locations.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-ink-faint">
                No locations yet. Add the target first — the facility plan depends on it.
              </p>
            ) : (
              <ul className="divide-y divide-edge">
                {mission.locations.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-4 py-2.5">
                    <Badge tone={LOCATION_KIND_TONE[l.kind]} dot={false} className="w-[72px] justify-center">
                      {LOCATION_KIND_LABEL[l.kind]}
                    </Badge>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">
                        {l.label && <span className="font-medium">{l.label} — </span>}
                        {displayAddress(l.address)}
                      </p>
                      {l.notes && <p className="truncate text-[12px] text-ink-faint">{l.notes}</p>}
                    </div>
                    <span className="data hidden text-[11px] text-ink-faint xl:block">
                      {l.lat.toFixed(4)}, {l.lng.toFixed(4)}
                    </span>
                    {canEdit && (
                      <LocationRowActions
                        missionId={mission.id}
                        location={{
                          id: l.id,
                          kind: l.kind,
                          label: l.label,
                          address: l.address,
                          notes: l.notes,
                          lat: l.lat,
                          lng: l.lng,
                        }}
                        mapsApiKey={mapsApiKey}
                        mapView={mapView}
                        anchor={mapAnchor}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* What's known about the target's town */}
          {town && (townHasContent || canAddNotes) && (
            <TownNotesCard
              missionId={mission.id}
              town={townRecord ?? town}
              record={townRecord}
              canAddNotes={canAddNotes}
              canFillEms={
                canEdit && townRecord !== null && Object.keys(emsToFill(mission, townRecord.ems)).length > 0
              }
            />
          )}

          {/* Crews */}
          <Card>
            <CardHeader
              title={
                <span className="flex items-center gap-1.5">
                  <IconUsers className="size-3.5" /> Crews & assignments
                </span>
              }
              action={
                canEdit && (
                  <div className="flex gap-1.5">
                    <Modal title="Add crew" trigger={<Button variant="ghost" size="sm"><IconPlus /> Crew</Button>}>
                      <CrewForm missionId={mission.id} vehicles={missionVehicleOptions} />
                    </Modal>
                    <Modal
                      title="Assign personnel"
                      trigger={<Button variant="ghost" size="sm"><IconPlus /> Assign</Button>}
                    >
                      <AssignmentForm
                        missionId={mission.id}
                        personnel={assignable}
                        crews={crewOptions}
                      />
                    </Modal>
                  </div>
                )
              }
            />
            <div className="space-y-4 p-4">
              {mission.crews.map((crew) => (
                <div key={crew.id} className="rounded-(--radius-control) border border-edge bg-surface-2">
                  <div className="flex items-center gap-2.5 border-b border-edge px-3 py-2">
                    <span className="text-sm font-semibold">{crew.name}</span>
                    {crew.vehicle && crew.vehicle.designator !== crew.name && (
                      <Badge tone="info" dot={false} className="data">
                        {crew.vehicle.designator}
                      </Badge>
                    )}
                    {canSetStatus ? (
                      <CrewStatusButton
                        missionId={mission.id}
                        crewId={crew.id}
                        crewName={crew.name}
                        statusTypes={statusTypeOptions}
                        current={
                          crew.statusEvents[0]
                            ? {
                                typeId: crew.statusEvents[0].statusTypeId,
                                name: crew.statusEvents[0].statusType.name,
                                color: crew.statusEvents[0].statusType.color,
                                at: formatClock(crew.statusEvents[0].createdAt),
                              }
                            : null
                        }
                      />
                    ) : (
                      crew.statusEvents[0] && (
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
                          style={{
                            backgroundColor: `${crew.statusEvents[0].statusType.color}26`,
                            color: crew.statusEvents[0].statusType.color,
                          }}
                        >
                          {crew.statusEvents[0].statusType.name}
                        </span>
                      )
                    )}
                    {crew.notes && <span className="truncate text-[12px] text-ink-faint">{crew.notes}</span>}
                    {canEdit && (
                      <span className="ml-auto flex items-center gap-1">
                        <Modal title="Edit crew" trigger={<Button variant="ghost" size="sm">Edit</Button>}>
                          <CrewForm
                            missionId={mission.id}
                            vehicles={missionVehicleOptions}
                            initial={{
                              id: crew.id,
                              name: crew.name,
                              vehicleId: crew.vehicleId ?? "",
                              notes: crew.notes,
                            }}
                          />
                        </Modal>
                        <CrewDelete missionId={mission.id} crewId={crew.id} />
                      </span>
                    )}
                  </div>
                  {crew.members.length === 0 ? (
                    <p className="px-3 py-3 text-[12px] text-ink-faint">No members yet.</p>
                  ) : (
                    <ul className="divide-y divide-edge/60">
                      {crew.members.map((m) => (
                        <AssignmentRow
                          key={m.id}
                          missionId={mission.id}
                          assignment={m}
                          personnel={allPersonnel}
                          crews={crewOptions}
                          canEdit={canEdit}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              ))}

              {unassigned.length > 0 && (
                <div>
                  <p className="kicker mb-1.5">Unassigned pool</p>
                  <ul className="divide-y divide-edge/60 rounded-(--radius-control) border border-edge">
                    {unassigned.map((a) => (
                      <AssignmentRow
                        key={a.id}
                        missionId={mission.id}
                        assignment={a}
                        personnel={allPersonnel}
                        crews={crewOptions}
                        canEdit={canEdit}
                      />
                    ))}
                  </ul>
                </div>
              )}

              {mission.crews.length === 0 && mission.assignments.length === 0 && (
                <p className="py-2 text-center text-[13px] text-ink-faint">
                  Nobody assigned yet. Add a crew, then assign personnel to it.
                </p>
              )}

              {/* Medical direction — every mission needs at least one. */}
              <div>
                <div className="mb-1.5 flex items-center gap-2">
                  <p className="kicker">Medical direction</p>
                  {canEdit && (
                    <span className="ml-auto">
                      <MedicalDirectorPicker
                        missionId={mission.id}
                        suggested={directors.suggested}
                        others={directors.others}
                      />
                    </span>
                  )}
                </div>
                {mission.medicalDirectors.length === 0 ? (
                  <p className="rounded-(--radius-control) border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn">
                    No medical director assigned — every mission needs at least one.
                  </p>
                ) : (
                  <ul className="divide-y divide-edge/60 rounded-(--radius-control) border border-edge">
                    {mission.medicalDirectors.map((d) => (
                      <li key={d.personnelId} className="flex items-center gap-3 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">{d.personnel.name}</p>
                          <p className="truncate text-[12px] text-ink-faint">
                            {[d.personnel.title, d.personnel.phone].filter(Boolean).join(" · ") || "—"}
                          </p>
                        </div>
                        {canEdit && <MedicalDirectorRemove missionId={mission.id} personnelId={d.personnelId} />}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          {/* Vehicles */}
          <Card>
            <CardHeader
              title="Vehicles"
              action={canEdit && <MissionVehiclePicker missionId={mission.id} available={availableVehicles.map((v) => ({ id: v.id, designator: v.designator }))} />}
            />
            {mission.vehicles.length === 0 ? (
              <p className="px-4 py-5 text-center text-[13px] text-ink-faint">No vehicles attached.</p>
            ) : (
              <ul className="divide-y divide-edge">
                {mission.vehicles.map((mv) => (
                  <li key={mv.vehicleId} className="flex items-center gap-3 px-4 py-2.5">
                    <span className="data text-sm font-semibold">{mv.vehicle.designator}</span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink-faint">{mv.vehicle.type}</span>
                    {canEdit && <MissionVehicleRemove missionId={mission.id} vehicleId={mv.vehicleId} />}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Local EMS */}
          <LocalEmsCard
            canEdit={canEdit}
            mapsApiKey={mapsApiKey}
            mapView={mapView}
            anchor={mapAnchor}
            data={localEms}
          />

          {/* Med plan */}
          <FacilityPlan
            missionId={mission.id}
            target={target ? { label: target.label, address: target.address } : null}
            goTime={mission.goTime?.toISOString() ?? null}
            canGenerate={canGenerate}
            timesFrom={timesFetchedAt ? formatDateTime(new Date(timesFetchedAt)) : null}
            blankCount={planFields?.blank.length ?? 0}
            checklistForms={
              canEdit && canGenerate
                ? {
                    mapsApiKey,
                    mapView,
                    anchor: mapAnchor,
                    localEms,
                    vehicles: missionVehicleOptions,
                    crews: crewOptions,
                    personnel: assignable,
                    directors,
                    timezoneLabel: timezoneLong(),
                  }
                : null
            }
            initialPicker={planPicker}
            templateStale={templateStale}
            planOutdated={planOutdated}
            latestNote={
              mission.notes[0]
                ? { content: mission.notes[0].content, generatedAt: mission.notes[0].generatedAt.toISOString() }
                : null
            }
          />

          {/* Status timeline */}
          {mission.statusEvents.length > 0 && (
            <Card>
              <CardHeader title="Activity" />
              <ul className="max-h-96 divide-y divide-edge/60 overflow-y-auto">
                {mission.statusEvents.map((e) => (
                  <li key={e.id} className="flex items-start gap-2.5 px-4 py-2.5">
                    <span
                      className="mt-1 size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: e.statusType.color }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px]">
                        <span className="font-semibold">{e.crew.name}</span>{" "}
                        <span style={{ color: e.statusType.color }}>{e.statusType.name}</span>
                      </p>
                      {e.note && <p className="truncate text-[12px] text-ink-muted">{e.note}</p>}
                      <p className="text-[11px] text-ink-faint">
                        {e.createdBy?.name ?? "—"}
                      </p>
                    </div>
                    <span className="data shrink-0 text-[11px] text-ink-faint">{formatClock(e.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function AssignmentRow({
  missionId,
  assignment,
  personnel,
  crews,
  canEdit,
}: {
  missionId: string;
  assignment: {
    id: string;
    personnelId: string;
    role: string;
    crewId: string | null;
    personnel: { name: string; callsign: string; title: string };
  };
  personnel: { id: string; name: string; callsign: string; title: string }[];
  crews: { id: string; name: string }[];
  canEdit: boolean;
}) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {assignment.personnel.name}
          {assignment.personnel.callsign && (
            <span className="data ml-2 text-[11px] text-accent-bright">{assignment.personnel.callsign}</span>
          )}
        </p>
        <p className="truncate text-[12px] text-ink-faint">
          {assignment.role || assignment.personnel.title || "—"}
        </p>
      </div>
      {canEdit && (
        <span className="flex items-center gap-1">
          <Modal title="Edit assignment" trigger={<Button variant="ghost" size="sm">Edit</Button>}>
            <AssignmentForm
              missionId={missionId}
              personnel={personnel.map((p) => ({ id: p.id, name: p.name, callsign: p.callsign, title: p.title }))}
              crews={crews}
              initial={{
                personnelId: assignment.personnelId,
                role: assignment.role,
                crewId: assignment.crewId ?? "",
              }}
            />
          </Modal>
          <AssignmentRemove missionId={missionId} assignmentId={assignment.id} />
        </span>
      )}
    </li>
  );
}
