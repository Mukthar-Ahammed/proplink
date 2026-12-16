import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { AdminPermission } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";

import {
  DEFAULT_PLATFORM_SETTINGS,
  platformSettingsSchema,
  readPlatformSettings,
  type PlatformSettings,
} from "./settingsSchema";

/**
 * Admin-managed platform settings (Developer Brief v3.0 §7, §12; ADR-091).
 * Every save adds a version. A competition records the version it opened
 * with and keeps using it, so changing a weight never moves a competition
 * that is already running.
 */

export type AdminActor = { profileId: string; legacyUserId: string };
export type VersionedSettings = { version: number; settings: PlatformSettings };
export type SettingsResult =
  { ok: true; version: number } | { ok: false; error: string; status: number };

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });

/** The settings in force now. Version 0 is the built-in defaults. */
export async function getPlatformSettings(): Promise<VersionedSettings> {
  const row = await db.platformSettingsVersion.findFirst({
    orderBy: { version: "desc" },
  });
  if (!row) return { version: 0, settings: DEFAULT_PLATFORM_SETTINGS };
  return { version: row.version, settings: readPlatformSettings(row.settings) };
}

/** The settings a competition opened with. Null when that version never existed. */
export async function getPlatformSettingsAt(
  version: number,
): Promise<VersionedSettings | null> {
  if (version === 0) return { version: 0, settings: DEFAULT_PLATFORM_SETTINGS };
  const row = await db.platformSettingsVersion.findUnique({ where: { version } });
  return row
    ? { version: row.version, settings: readPlatformSettings(row.settings) }
    : null;
}

export async function listPlatformSettingsVersions(take = 20) {
  return db.platformSettingsVersion.findMany({
    orderBy: { version: "desc" },
    take,
    select: { version: true, note: true, createdAt: true, createdBy: true },
  });
}

/** Saves a new version. Needs the system integrations permission, like the other Admin settings; audited. */
export async function updatePlatformSettings(
  admin: AdminActor,
  raw: unknown,
  note?: string | null,
): Promise<SettingsResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.SYSTEM_INTEGRATIONS))) {
    return bad("You need the system integrations permission", 403);
  }
  const parsed = platformSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return bad(
      parsed.error.issues[0]?.message ?? "Check the values (each has an allowed range)",
    );
  }
  const cleanNote = typeof note === "string" ? note.trim().slice(0, 500) : "";
  const row = await db.platformSettingsVersion.create({
    data: {
      settings: parsed.data as Prisma.InputJsonValue,
      note: cleanNote.length > 0 ? cleanNote : null,
      createdBy: admin.profileId,
    },
    select: { version: true },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PLATFORM_SETTINGS_UPDATED",
    entity: "PlatformSettingsVersion",
    entityId: String(row.version),
    meta: parsed.data as Prisma.InputJsonValue,
  });
  return { ok: true, version: row.version };
}
