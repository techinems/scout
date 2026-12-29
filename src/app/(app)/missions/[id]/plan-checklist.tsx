"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { ModalDialog, ModalScope } from "@/components/ui/modal";
import { PhoneInput } from "@/components/phone-input";
import type { MapAnchor } from "@/components/map-picker";
import { cn } from "@/lib/cn";
import { isInline, PLAN_FIELDS, type InlineFieldId, type PlanFieldId } from "@/lib/medplan/fields";
import type { PlanFields } from "@/lib/medplan/plan-fields";
import { savePlanFields } from "../actions";
import { getPlanFields } from "./facility-actions";
import { LocalEmsForm, type LocalEmsData } from "./local-ems";
import {
  AssignmentForm,
  CrewForm,
  LocationForm,
  type CrewOption,
  type MapView,
  type PersonnelOption,
  type VehicleOption,
} from "./mission-forms";

/** What the mission page's own forms need, so the checklist can open them. */
export type ChecklistForms = {
  mapsApiKey: string | null;
  mapView: MapView;
  anchor: MapAnchor | null;
  localEms: LocalEmsData;
  vehicles: VehicleOption[];
  crews: CrewOption[];
  /** People not on the mission yet. */
  personnel: PersonnelOption[];
  directors: { suggested: PersonnelOption[]; others: PersonnelOption[] };
  timezoneLabel: string;
};

type Values = Partial<Record<InlineFieldId, string>>;
type Step = { at: "list" } | { at: "busy" } | { at: "form"; id: PlanFieldId; saved: number };

/** Add the town's saved details to fields nobody has touched. */
function withSuggestions(values: Values, fields: PlanFields): Values {
  return { ...fields.suggested?.ems, ...values };
}

/**
 * Shown before generating when the template prints something the mission
 * doesn't have. Text goes in right here; anything bigger opens its usual
 * form, one after another, and the plan is generated at the end.
 */
export function PlanChecklist({
  missionId,
  initial,
  askAll,
  forms,
  onClose,
  onGenerate,
}: {
  missionId: string;
  initial: PlanFields;
  /** Also ask for fields that were left blank before. */
  askAll: boolean;
  forms: ChecklistForms;
  onClose: () => void;
  /** Gets every field that is still missing, to be left blank. */
  onGenerate: (leaveBlank: PlanFieldId[]) => void;
}) {
  const [fields, setFields] = useState(initial);
  const [values, setValues] = useState<Values>(() => withSuggestions({}, initial));
  const [step, setStep] = useState<Step>({ at: "list" });
  /** Forms passed over or finished, so the walk doesn't return to them. */
  const [visited, setVisited] = useState<PlanFieldId[]>([]);
  /** The user has moved on from the list, so its empty fields are meant. */
  const [listDone, setListDone] = useState(false);
  /** The town's details were filled in since the list was last on screen. */
  const unseen = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const asks = (f: PlanFields) => f.missing.filter((id) => askAll || !f.blank.includes(id));
  const open = asks(fields);
  const inline = open.filter(isInline);
  const formIds = open.filter((id) => !isInline(id));
  const formsLeft = formIds.some((id) => !visited.includes(id));
  // Anything asked for at the start that has since been filled in.
  const done = asks(initial).filter((id) => !fields.missing.includes(id));
  const needsTarget = fields.missing.includes("target");

  const refresh = async (): Promise<PlanFields> => {
    const next = (await getPlanFields(missionId)) ?? fields;
    setFields(next);
    if (Object.keys(next.suggested?.ems ?? {}).some((id) => values[id as InlineFieldId] === undefined)) {
      unseen.current = true;
    }
    setValues((v) => withSuggestions(v, next));
    return next;
  };

  const backToList = (message: string | null = null) => {
    unseen.current = false;
    setError(message);
    setListDone(false);
    setStep({ at: "list" });
  };

  /** Save what was typed. False, with the reason shown, if that failed. */
  const saveTyped = async (f: PlanFields): Promise<boolean> => {
    const typed = Object.fromEntries(
      f.missing.filter(isInline).flatMap((id) => (values[id]?.trim() ? [[id, values[id]]] : [])),
    ) as Values;
    if (Object.keys(typed).length === 0) return true;
    const res = await savePlanFields(missionId, typed);
    if (!res.ok) backToList(res.error);
    return res.ok;
  };

  const finish = async (f: PlanFields) => {
    if (!(await saveTyped(f))) return;
    const latest = await refresh();
    if (latest.missing.includes("target")) return backToList("Add the target address first.");
    onGenerate(latest.missing);
  };

  /** Open the next form that is still needed, or generate if there is none. */
  const advance = async (f: PlanFields, passed: PlanFieldId[], leftList: boolean) => {
    setVisited(passed);
    const next = asks(f).find((id) => !isInline(id) && !passed.includes(id));
    if (next) return setStep({ at: "form", id: next, saved: 0 });
    const unanswered = asks(f).some((id) => isInline(id) && !values[id]?.trim());
    // Setting the target can bring in the town's Local EMS details, which
    // aren't saved to the mission until somebody has looked at them.
    if (unseen.current || (!leftList && unanswered)) return backToList();
    await finish(f);
  };

  const run = (work: () => Promise<void>) => {
    setError(null);
    startTransition(async () => {
      try {
        await work();
      } catch (err) {
        console.error("Med plan checklist failed:", err);
        backToList("Something went wrong. Try again.");
      }
    });
  };

  const onContinue = () =>
    run(async () => {
      if (!(await saveTyped(fields))) return;
      setListDone(true);
      await advance(await refresh(), visited, true);
    });

  const onFormSaved = (id: PlanFieldId, saved: number) => {
    // Leaves the form at once, so it can't report the same save twice.
    setStep({ at: "busy" });
    run(async () => {
      const next = await refresh();
      // Crews usually have more than one person: stay until told to go on.
      if (id === "crewMembers") setStep({ at: "form", id, saved: saved + 1 });
      else await advance(next, [...visited, id], listDone);
    });
  };

  const openForm = (id: PlanFieldId) => {
    setError(null);
    setStep({ at: "form", id, saved: 0 });
  };
  const set = (id: InlineFieldId) => (value: string) => setValues((v) => ({ ...v, [id]: value }));
  const fromTown = fields.suggested && inline.some((id) => id in (fields.suggested?.ems ?? {}));

  return (
    <ModalDialog
      open
      onClose={onClose}
      title={step.at === "form" ? PLAN_FIELDS[step.id].label : "Before you generate"}
    >
      {step.at === "busy" && <p className="py-6 text-center text-[13px] text-ink-faint">Saving…</p>}

      {step.at === "form" && (
        <>
          <div className="mb-4 flex items-center justify-between gap-3 rounded-(--radius-control) bg-surface-2 px-3 py-2">
            <p className="text-[12px] text-ink-muted">
              {step.saved > 0
                ? `${step.saved} assigned. Add another, or go on.`
                : step.id === "target"
                  ? "Needed: distances are measured from it."
                  : "The med plan includes this."}
            </p>
            {step.id !== "target" && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => run(() => advance(fields, [...visited, step.id], listDone))}
              >
                {step.saved > 0 ? "Next" : "Leave blank"}
              </Button>
            )}
          </div>
          <ModalScope close={() => backToList()}>
            <FieldForm
              // Nothing from the mission: saving refreshes it, and a new key
              // then would reset the form before it could report the save.
              key={`${step.id}-${step.saved}`}
              id={step.id}
              missionId={missionId}
              forms={forms}
              onSaved={() => onFormSaved(step.id, step.saved)}
            />
          </ModalScope>
        </>
      )}

      {step.at === "list" && (
        <div className="space-y-4">
          <p className="text-[13px] text-ink-muted">
            {open.length > 0
              ? "The med plan includes these, but this mission doesn’t have them yet. Fill in what you can. Anything left empty stays blank in the plan."
              : "Everything the med plan needs is filled in."}
          </p>

          {needsTarget && <FormRow id="target" disabled={pending} onSet={openForm} />}

          {inline.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {inline.map((id) => (
                <div key={id} className={cn(id === "comms" && "sm:col-span-2")}>
                  <InlineField id={id} value={values[id] ?? ""} onChange={set(id)} forms={forms} />
                </div>
              ))}
            </div>
          )}
          {fromTown && (
            <p className="text-[12px] text-info">
              {`Local EMS details are filled in from what’s saved for ${fields.suggested?.town}. Check them first.`}
            </p>
          )}

          {done.length > 0 && (
            <p className="text-[12px] text-ink-faint">{`Added: ${done.map((id) => PLAN_FIELDS[id].label).join(", ")}`}</p>
          )}
          {formIds
            .filter((id) => id !== "target")
            .map((id) => (
              <FormRow key={id} id={id} disabled={pending} onSet={openForm} />
            ))}

          {error && <p className="text-[13px] text-danger">{error}</p>}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            {formsLeft && !needsTarget && (
              <Button variant="ghost" disabled={pending} onClick={() => run(() => finish(fields))}>
                Leave the rest blank
              </Button>
            )}
            <Button disabled={pending} onClick={onContinue}>
              {pending ? "Saving…" : formsLeft ? "Continue" : "Generate"}
            </Button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}

/** Something too big to type into the list, with the button that opens its form. */
function FormRow({ id, disabled, onSet }: { id: PlanFieldId; disabled: boolean; onSet: (id: PlanFieldId) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-(--radius-control) border border-edge px-3 py-2 text-sm">
      <span>
        {PLAN_FIELDS[id].label}
        {id === "target" && <span className="ml-2 text-[12px] text-warn">Required</span>}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-label={`Set ${PLAN_FIELDS[id].label}`}
        onClick={() => onSet(id)}
      >
        Set
      </Button>
    </div>
  );
}

function InlineField({
  id,
  value,
  onChange,
  forms,
}: {
  id: InlineFieldId;
  value: string;
  onChange: (value: string) => void;
  forms: ChecklistForms;
}) {
  const inputId = `plan-${id}`;
  const label = PLAN_FIELDS[id].label;
  const text = { id: inputId, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  switch (id) {
    case "goTime":
      return (
        <Field label={`${label} (${forms.timezoneLabel})`} htmlFor={inputId}>
          <Input {...text} type="datetime-local" className="data" />
        </Field>
      );
    case "comms":
      return (
        <Field label={`${label} (one per line)`} htmlFor={inputId}>
          <Textarea {...text} placeholder={"STOP1e\nSOPS3"} className="data" />
        </Field>
      );
    case "medcon": {
      const { suggested, others } = forms.directors;
      const option = (p: PersonnelOption) => (
        <option key={p.id} value={p.id}>
          {p.title ? `${p.name} — ${p.title}` : p.name}
        </option>
      );
      return (
        <Field label={label} htmlFor={inputId}>
          <Select {...text}>
            <option value="">Leave blank</option>
            {suggested.length > 0 && <optgroup label="Medical directors">{suggested.map(option)}</optgroup>}
            {others.length > 0 && <optgroup label="Other personnel">{others.map(option)}</optgroup>}
          </Select>
        </Field>
      );
    }
    case "localEmsDispatchPhone":
    case "localEmsPocPhone":
      return (
        <Field label={label} htmlFor={inputId}>
          <PhoneInput id={inputId} name={id} value={value} onValueChange={onChange} />
        </Field>
      );
    case "localEmsName":
      return (
        <Field label={label} htmlFor={inputId}>
          <Input {...text} placeholder="Springfield EMS" />
        </Field>
      );
    case "localEmsPocName":
      return (
        <Field label={label} htmlFor={inputId}>
          <Input {...text} placeholder="Deputy Chief Smith" />
        </Field>
      );
  }
}

/** The mission page's own form for a field. */
function FieldForm({
  id,
  missionId,
  forms,
  onSaved,
}: {
  id: PlanFieldId;
  missionId: string;
  forms: ChecklistForms;
  onSaved: () => void;
}) {
  const map = { mapsApiKey: forms.mapsApiKey, mapView: forms.mapView, anchor: forms.anchor };
  switch (id) {
    case "target":
      return <LocationForm missionId={missionId} {...map} defaultKind="TARGET" onSaved={onSaved} />;
    case "lz":
      return <LocationForm missionId={missionId} {...map} defaultKind="LZ" onSaved={onSaved} />;
    case "staging":
      return <LocalEmsForm data={forms.localEms} {...map} stagingOnly onSaved={onSaved} />;
    case "crew":
      return <CrewForm missionId={missionId} vehicles={forms.vehicles} onSaved={onSaved} />;
    case "crewMembers":
      return (
        <AssignmentForm missionId={missionId} personnel={forms.personnel} crews={forms.crews} onSaved={onSaved} />
      );
    default:
      return null;
  }
}
