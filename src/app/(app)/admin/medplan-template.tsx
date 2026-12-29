"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/app/(app)/facilities/actions";
import { TEMPLATE_VARIABLES } from "@/lib/medplan/default-template";
import { renderTemplate, toHtml } from "@/lib/medplan/template";
import { SAMPLE_CONTEXT } from "@/lib/medplan/sample-context";

type Preview = { html: string } | { error: string };

/**
 * Render a template with the sample mission, through the same HTML
 * conversion the Copy button uses — so headings show as headings here
 * exactly as they'll paste into Notes. toHtml escapes all text.
 */
function renderPreview(template: string): Preview {
  try {
    return { html: toHtml(renderTemplate(template, SAMPLE_CONTEXT)) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid template" };
  }
}
import { resetMedplanTemplate, saveMedplanTemplate } from "./actions";

export function MedplanTemplateEditor({
  current,
  isCustomized,
}: {
  /** The template in effect right now (custom or default). */
  current: string;
  isCustomized: boolean;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(saveMedplanTemplate, null);
  const [resetting, startReset] = useTransition();
  const [saved, setSaved] = useState(false);
  const [showRef, setShowRef] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const showPreview = () => {
    setPreview(renderPreview(textareaRef.current?.value ?? current));
    // Bring it into view on small screens where it lands below the fold.
    requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  useEffect(() => {
    if (!state?.ok) return;
    const show = setTimeout(() => setSaved(true), 0);
    const hide = setTimeout(() => setSaved(false), 2000);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [state]);

  return (
    <form action={formAction} className="space-y-3">
      <p className="text-[12px] text-ink-faint">
        {"{{variable}}"} inserts a value; {"{{#section}}…{{/section}}"} repeats for each item (or skips when
        empty). When the note is copied, the first <span className="data"># </span> line pastes into Notes as the
        Title, and <span className="data">## </span> lines as Headings. Notes takes only one Title per paste, so
        any later <span className="data"># </span> is a Heading too. **bold** works.{" "}
        <button
          type="button"
          onClick={() => setShowRef((v) => !v)}
          className="text-accent-bright underline-offset-2 hover:underline"
        >
          {showRef ? "Hide variables" : "Show all variables"}
        </button>
      </p>

      {showRef && (
        <div className="grid gap-3 rounded-(--radius-control) border border-edge bg-surface-2 p-3 sm:grid-cols-2">
          {TEMPLATE_VARIABLES.map((group) => (
            <div key={group.section}>
              <p className="data mb-1 text-[11px] font-semibold text-ink-muted">{group.section}</p>
              <ul className="space-y-0.5">
                {group.items.map((v) => (
                  <li key={v.name} className="text-[11px] text-ink-faint">
                    <span className="data text-ink-muted">{`{{${v.name}}}`}</span> — {v.doc}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        name="template"
        defaultValue={current}
        key={current}
        // Keep an open preview in step with edits.
        onInput={(e) => preview && setPreview(renderPreview(e.currentTarget.value))}
        spellCheck={false}
        className="data min-h-72 w-full rounded-(--radius-control) border border-edge bg-bg p-3 text-[12px] leading-relaxed text-ink focus:border-edge-strong"
      />

      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}

      <div className="flex items-center justify-between">
        <span className="text-[11px] text-ink-faint">
          {isCustomized ? "Using a customized template." : "Using the built-in default."}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => (preview ? setPreview(null) : showPreview())}
          >
            {preview ? "Hide preview" : "Preview"}
          </Button>
          {isCustomized && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resetting}
              onClick={() => {
                if (confirm("Discard the custom template and restore the default?")) {
                  startReset(async () => {
                    await resetMedplanTemplate();
                  });
                }
              }}
            >
              Reset to default
            </Button>
          )}
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Validating…" : saved ? "Saved ✓" : "Save template"}
          </Button>
        </div>
      </div>

      {preview && (
        <div ref={previewRef} className="rounded-(--radius-control) border border-edge bg-surface-2">
          <div className="flex items-center justify-between border-b border-edge px-3 py-2">
            <span className="kicker">Preview · sample data</span>
            <span className="text-[11px] text-ink-faint">As it pastes into Notes — updates as you type</span>
          </div>
          {"error" in preview ? (
            <p className="px-4 py-3 text-[13px] text-danger">Template error: {preview.error}</p>
          ) : (
            <div
              className="medplan-preview max-h-[32rem] overflow-y-auto px-4 py-3"
              dangerouslySetInnerHTML={{ __html: preview.html }}
            />
          )}
        </div>
      )}
    </form>
  );
}
