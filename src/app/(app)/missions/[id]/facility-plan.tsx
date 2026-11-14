"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/field";
import { IconCopy, IconRoute } from "@/components/icons";
import { toHtml, toPlainText } from "@/lib/medplan/template";
import { copyRichText } from "@/lib/clipboard";
import type { PickerCategory } from "@/lib/medplan/plan";
import { generateFacilityPlan, refreshPlanTemplate, setFacilityChoice, type GenerateResult } from "./facility-actions";

export function FacilityPlan({
  missionId,
  target,
  goTime,
  canGenerate,
  latestNote,
  initialPicker,
  templateStale,
}: {
  missionId: string;
  target: { label: string; address: string } | null;
  goTime: string | null;
  canGenerate: boolean;
  latestNote: { content: string; generatedAt: string } | null;
  /** Facility alternatives from the latest plan; null for plans made before picks existed. */
  initialPicker: PickerCategory[] | null;
  /** The template changed after the latest plan was rendered. */
  templateStale: boolean;
}) {
  const [note, setNote] = useState<string | null>(latestNote?.content ?? null);
  const [picker, setPicker] = useState<PickerCategory[] | null>(initialPicker);
  const [stale, setStale] = useState(templateStale);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const plain = note ? toPlainText(note) : null;

  const run = (action: () => Promise<GenerateResult>) =>
    startTransition(async () => {
      setError(null);
      const res = await action();
      if (res.ok) {
        setNote(res.content);
        setPicker(res.picker);
        setStale(false);
      } else {
        setError(res.error);
      }
    });
  const generate = () => run(() => generateFacilityPlan(missionId));
  const choose = (categoryId: string, value: string) => run(() => setFacilityChoice(missionId, categoryId, value));

  /**
   * Copy both flavors: text/html carries real <h1>/<h2> headings, which iOS
   * (Notes, Mail, …) maps onto its Title/Heading paragraph styles on paste;
   * text/plain is the fallback for plain-text targets. copyRichText walks a
   * compatibility chain (async clipboard → execCommand → plain writeText) so
   * it also works over plain http, where the modern clipboard API is
   * unavailable.
   */
  const copy = async () => {
    if (!note || !plain) return;
    setCopyError(null);
    const ok = await copyRichText(toHtml(note), plain);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      setCopyError("Copy failed — your browser blocked clipboard access. Select the text and copy manually.");
    }
  };

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-1.5">
            <IconRoute className="size-3.5" /> Med plan
          </span>
        }
        action={
          canGenerate && (
            <Button variant="ghost" size="sm" disabled={pending || !target} onClick={generate}>
              {pending ? "Computing…" : note ? "Regenerate" : "Generate"}
            </Button>
          )
        }
      />
      <div className="p-4">
        {!target && (
          <p className="text-[13px] text-ink-faint">
            Add a <span className="font-semibold text-accent-bright">target</span> location first —
            closest facilities are computed from it{goTime ? ", in traffic at go-time" : ""}.
          </p>
        )}

        {target && !note && !pending && (
          <p className="text-[13px] text-ink-faint">
            Computes the closest facility of each category from the target
            {goTime ? " with traffic at go-time" : ""}, estimates aeromedical response, and formats
            it as a note for your phone. The layout is editable in Administration → Med plan template.
          </p>
        )}

        {error && <p className="mb-3 text-[13px] text-danger">{error}</p>}

        {stale && note && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-(--radius-control) border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn">
            <span className="flex-1">The med plan template changed after this plan was made.</span>
            {canGenerate && (
              <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => refreshPlanTemplate(missionId))}>
                Apply template
              </Button>
            )}
          </div>
        )}

        {note && picker && picker.length > 0 && (
          <div className="mb-3 space-y-2.5">
            <p className="kicker">Facilities</p>
            {picker.map((cat) => (
              <div key={cat.id}>
                <span className="mb-0.5 block truncate text-[11px] text-ink-muted">{cat.name}</span>
                <div className="min-w-0">
                  <Select
                    value={cat.isDefault ? "default" : cat.selected}
                    disabled={!canGenerate || pending}
                    onChange={(e) => choose(cat.id, e.target.value)}
                    className="!h-8 text-[12px]"
                    aria-label={`${cat.name} facility`}
                  >
                    <option value="default">
                      {cat.selected === "none"
                        ? "Auto — not listed"
                        : `Auto — ${cat.options.find((o) => o.id === cat.selected)?.label ?? "closest"}`}
                    </option>
                    {cat.options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                    <option value="none">Don&apos;t list</option>
                  </Select>
                  {cat.note && cat.isDefault && <p className="mt-0.5 text-[11px] text-ink-faint">{cat.note}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
        {note && !picker && canGenerate && (
          <p className="mb-3 text-[12px] text-ink-faint">Regenerate to choose facilities per category.</p>
        )}

        {plain && (
          <>
            <pre className="data max-h-96 overflow-auto rounded-(--radius-control) border border-edge bg-bg p-3 text-[12px] leading-relaxed whitespace-pre-wrap">
              {plain}
            </pre>
            <div className="mt-3 flex items-center gap-3">
              <Button variant="outline" size="sm" onClick={copy}>
                <IconCopy /> {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            {copyError && <p className="mt-2 text-[13px] text-danger">{copyError}</p>}
            <p className="mt-2 text-[11px] text-ink-faint">Paste into iOS Notes — headings keep their styles.</p>
          </>
        )}
      </div>
    </Card>
  );
}
