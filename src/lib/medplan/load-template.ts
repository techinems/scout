import "server-only";
import { db } from "@/lib/db";
import { DEFAULT_MEDPLAN_TEMPLATE, MEDPLAN_TEMPLATE_KEY } from "./default-template";
import { renderTemplate, type TemplateContext } from "./template";

/**
 * The template in effect plus a version tag (when it was last saved, or
 * "default"). Notes record the version they were rendered with so the
 * mission page can flag plans made with an older template.
 */
export async function loadTemplate(): Promise<{ template: string; version: string }> {
  const setting = await db.appSetting.findUnique({ where: { key: MEDPLAN_TEMPLATE_KEY } });
  return setting
    ? { template: setting.value, version: setting.updatedAt.toISOString() }
    : { template: DEFAULT_MEDPLAN_TEMPLATE, version: "default" };
}

export async function currentTemplateVersion(): Promise<string> {
  const setting = await db.appSetting.findUnique({
    where: { key: MEDPLAN_TEMPLATE_KEY },
    select: { updatedAt: true },
  });
  return setting ? setting.updatedAt.toISOString() : "default";
}

/** Render with the given template, falling back to the default if it's broken. */
export function renderWithFallback(template: string, context: TemplateContext): string {
  try {
    return renderTemplate(template, context);
  } catch (err) {
    console.error("Custom med plan template failed, falling back to default:", err);
    return renderTemplate(DEFAULT_MEDPLAN_TEMPLATE, context);
  }
}
