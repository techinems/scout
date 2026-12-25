"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Modal, useModal } from "@/components/ui/modal";
import { approveAccessRequest, rejectAccessRequest } from "./actions";
import { RoleChecklist, type RoleOption } from "./user-roles";

export type AccessRequestRow = {
  id: string;
  name: string;
  email: string;
  lastSeen: string;
  /** The address is on USERMAN_PRIMARY_DOMAIN, so the person belongs in Userman. */
  belongsInUserman: boolean;
};

export function AccessRequestList({ requests, roles }: { requests: AccessRequestRow[]; roles: RoleOption[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const reject = (request: AccessRequestRow) => {
    if (!confirm(`Reject the request from ${request.name}? They won't be able to sign in.`)) return;
    startTransition(async () => {
      const res = await rejectAccessRequest(request.id);
      setError(res.ok ? null : res.error);
    });
  };

  return (
    <>
      <ul className="divide-y divide-edge">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-sm font-medium">{r.name}</p>
              <p className="truncate text-[12px] text-ink-faint">{r.email}</p>
              <p className="data text-[11px] text-ink-faint">Last tried {r.lastSeen}</p>
              {r.belongsInUserman && (
                <p className="mt-1 text-[12px] text-warn">
                  This is a team address. Add this person in Userman instead of approving them here.
                </p>
              )}
            </div>
            <div className="flex gap-1.5">
              <Modal
                title={`Approve — ${r.name}`}
                trigger={
                  <Button variant="outline" size="sm">
                    Approve as local user
                  </Button>
                }
              >
                <ApproveForm request={r} roles={roles} />
              </Modal>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => reject(r)}>
                Reject
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
    </>
  );
}

function ApproveForm({ request, roles }: { request: AccessRequestRow; roles: RoleOption[] }) {
  const { close } = useModal();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const approve = () =>
    startTransition(async () => {
      const res = await approveAccessRequest(request.id, [...selected]);
      if (res.ok) close();
      else setError(res.error);
    });

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-muted">
        {request.belongsInUserman
          ? "This is a team address, so this person should be added in Userman instead. Approving creates a user that Userman doesn't manage."
          : "This creates a user that is looked after here in Scout, not in Userman."}
      </p>
      <RoleChecklist roles={roles} selected={selected} onChange={setSelected} />
      {selected.size === 0 && (
        <p className="text-[12px] text-ink-faint">With no role they can sign in, but not see anything.</p>
      )}
      {error && <p className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button onClick={approve} disabled={pending}>
          {pending ? "Approving…" : "Approve"}
        </Button>
      </div>
    </div>
  );
}
