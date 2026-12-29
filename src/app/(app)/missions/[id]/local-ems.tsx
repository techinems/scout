"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Modal, useModal } from "@/components/ui/modal";
import { Card, CardHeader } from "@/components/ui/card";
import { AddressInput } from "@/components/address-input";
import { MapPicker, type MapAnchor } from "@/components/map-picker";
import { PhoneInput } from "@/components/phone-input";
import { IconCross } from "@/components/icons";
import type { ActionResult } from "@/app/(app)/facilities/actions";
import { displayAddress } from "@/lib/address";
import { saveLocalEms } from "../actions";

type NearbyPlace = { name: string; address: string; distanceMeters: number };

export type LocalEmsData = {
  missionId: string;
  localEmsName: string;
  localEmsDispatchPhone: string;
  localEmsPocName: string;
  localEmsPocPhone: string;
  stagingName: string;
  stagingAddress: string;
  stagingLat: number | null;
  stagingLng: number | null;
  /** The target's town, if the agency entered here will be saved for it. */
  savedFor: string | null;
};

type MapProps = {
  mapsApiKey: string | null;
  mapView: { lat: number; lng: number; zoom: number; type: string };
  /** Mission target, shown on the staging map for context. */
  anchor: MapAnchor | null;
};

export function LocalEmsCard({ data, canEdit, ...map }: { data: LocalEmsData; canEdit: boolean } & MapProps) {
  const isEmpty =
    !data.localEmsName &&
    !data.localEmsDispatchPhone &&
    !data.localEmsPocName &&
    !data.stagingAddress &&
    !data.stagingName;

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-1.5">
            <IconCross className="size-3.5" /> Local EMS
          </span>
        }
        action={
          canEdit && (
            <Modal title="Local EMS" trigger={<Button variant="ghost" size="sm">{isEmpty ? "Set" : "Edit"}</Button>}>
              <LocalEmsForm data={data} {...map} />
            </Modal>
          )
        }
      />
      {isEmpty ? (
        <p className="px-4 py-5 text-center text-[13px] text-ink-faint">
          No local EMS details yet. They feed the med plan&apos;s Local EMS section.
        </p>
      ) : (
        <dl className="space-y-2 px-4 py-3 text-sm">
          {data.localEmsName && <Row label="Service" value={data.localEmsName} />}
          {data.localEmsDispatchPhone && <Row label="Dispatch" value={data.localEmsDispatchPhone} mono />}
          {data.localEmsPocName && (
            <Row
              label="POC"
              value={data.localEmsPocPhone ? `${data.localEmsPocName} · ${data.localEmsPocPhone}` : data.localEmsPocName}
            />
          )}
          {(data.stagingName || data.stagingAddress) && (
            <div className="flex gap-3">
              <dt className="kicker w-16 shrink-0 pt-0.5">Staging</dt>
              <dd className="min-w-0 flex-1">
                {data.stagingName && <span className="block font-medium">{data.stagingName}</span>}
                {data.stagingAddress && (
                  <span className={data.stagingName ? "block text-[13px] text-ink-muted" : ""}>
                    {displayAddress(data.stagingAddress)}
                  </span>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}
    </Card>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-3">
      <dt className="kicker w-16 shrink-0 pt-0.5">{label}</dt>
      <dd className={`min-w-0 flex-1 ${mono ? "data text-[13px]" : ""}`}>{value}</dd>
    </div>
  );
}

export function LocalEmsForm({
  data,
  mapsApiKey,
  mapView,
  anchor,
  stagingOnly = false,
  onSaved,
}: {
  data: LocalEmsData;
  /** Leave the service and contact out, and so unchanged. */
  stagingOnly?: boolean;
  /** Called instead of closing the modal. */
  onSaved?: () => void;
} & MapProps) {
  const { close } = useModal();
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(saveLocalEms, null);
  const [showManual, setShowManual] = useState(false);
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(
    data.stagingLat !== null && data.stagingLng !== null ? { lat: data.stagingLat, lng: data.stagingLng } : null,
  );
  // Only a pin the user moved overrides the address — otherwise editing the
  // address re-geocodes as before.
  const [pinMoved, setPinMoved] = useState(false);
  const [stagingName, setStagingName] = useState(data.stagingName);
  // AddressInput is uncontrolled; bumping the key re-mounts it with a new
  // default when the pin fills the address in.
  const [address, setAddress] = useState({ value: data.stagingAddress, key: 0 });
  const [nearby, setNearby] = useState<{ status: "idle" | "loading" | "done"; places: NearbyPlace[] }>({
    status: "idle",
    places: [],
  });
  const lookup = useRef(0);

  // What's at the pin: fill in its street address and offer named places.
  const lookUpPin = async (point: { lat: number; lng: number }) => {
    const id = ++lookup.current;
    setNearby({ status: "loading", places: [] });
    try {
      const res = await fetch(`/api/places/nearby?lat=${point.lat}&lng=${point.lng}`);
      const body = (await res.json()) as { address?: string | null; places?: NearbyPlace[] };
      if (id !== lookup.current) return;
      if (body.address) setAddress((a) => ({ value: body.address!, key: a.key + 1 }));
      setNearby({ status: "done", places: body.places ?? [] });
    } catch {
      if (id === lookup.current) setNearby({ status: "done", places: [] });
    }
  };

  useEffect(() => {
    if (state?.ok) (onSaved ?? close)();
  }, [state, close, onSaved]);

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="missionId" value={data.missionId} />
      {pinMoved && picked && !showManual && (
        <>
          <input type="hidden" name="manualLat" value={String(picked.lat)} />
          <input type="hidden" name="manualLng" value={String(picked.lng)} />
        </>
      )}

      {!stagingOnly && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Service name">
              <Input name="localEmsName" defaultValue={data.localEmsName} placeholder="Springfield EMS" />
            </Field>
            <Field label="Dispatch phone">
              <PhoneInput name="localEmsDispatchPhone" defaultValue={data.localEmsDispatchPhone} />
            </Field>
          </div>
          {data.savedFor && (
            <p className="text-[12px] text-ink-faint">
              {`The service and its dispatch phone are also saved for ${data.savedFor}.`}
            </p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Point of contact">
              <Input name="localEmsPocName" defaultValue={data.localEmsPocName} placeholder="Deputy Chief Smith" />
            </Field>
            <Field label="POC phone">
              <PhoneInput name="localEmsPocPhone" defaultValue={data.localEmsPocPhone} placeholder="(555) 555-0101" />
            </Field>
          </div>
        </>
      )}

      <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
        <Field label="Staging name">
          <Input
            name="stagingName"
            value={stagingName}
            onChange={(e) => setStagingName(e.target.value)}
            placeholder="Station 2, Dunkin' lot…"
          />
        </Field>
        <Field label="Staging address">
          <AddressInput
            key={address.key}
            name="stagingAddress"
            defaultValue={address.value}
            placeholder="10 Fire Rd — or pin it on the map"
          />
        </Field>
      </div>

      {mapsApiKey && (
        <MapPicker
          apiKey={mapsApiKey}
          initialView={mapView}
          anchor={anchor}
          value={picked}
          onChange={(point) => {
            setPicked(point);
            setPinMoved(true);
            void lookUpPin(point);
          }}
          pinLabel="EMS"
          hint={
            anchor
              ? "Optional: tap the map to pin the exact staging spot — the ring marks the target"
              : "Optional: tap the map to pin the exact staging spot"
          }
        />
      )}

      {nearby.status === "loading" && <p className="text-[12px] text-ink-faint">Looking up what&apos;s at the pin…</p>}
      {nearby.status === "done" && nearby.places.length > 0 && (
        <div>
          <p className="kicker mb-1.5">Places at the pin — tap to use</p>
          <ul className="max-h-44 divide-y divide-edge/60 overflow-y-auto rounded-(--radius-control) border border-edge">
            {nearby.places.map((p) => (
              <li key={`${p.name}|${p.address}`}>
                <button
                  type="button"
                  onClick={() => {
                    setStagingName(p.name);
                    setAddress((a) => ({ value: p.address, key: a.key + 1 }));
                  }}
                  className={cn(
                    "flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface-2",
                    stagingName === p.name && "bg-accent-soft",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{p.name}</span>
                    <span className="block truncate text-[11px] text-ink-faint">{displayAddress(p.address)}</span>
                  </span>
                  <span className="data shrink-0 text-[11px] text-ink-faint">{p.distanceMeters} m</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-ink-faint">
            Not listed? Type a name above — the address comes from the pin.
          </p>
        </div>
      )}
      {nearby.status === "done" && nearby.places.length === 0 && (
        <p className="text-[12px] text-ink-faint">No named places at the pin — type a name above if it has one.</p>
      )}

      <button
        type="button"
        onClick={() => setShowManual((v) => !v)}
        className="text-[12px] text-ink-faint underline-offset-2 hover:text-ink-muted hover:underline"
      >
        {showManual ? "Hide manual coordinates" : "Enter staging coordinates manually"}
      </button>
      {showManual && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Latitude">
            <Input name="manualLat" placeholder="42.2626" className="data" />
          </Field>
          <Field label="Longitude">
            <Input name="manualLng" placeholder="-71.8023" className="data" />
          </Field>
        </div>
      )}

      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
