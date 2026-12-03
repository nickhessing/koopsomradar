import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getRuntimeDatabaseUrl } from "@/lib/env";
import type {
  AreaDetails,
  AreaLevel,
  AreaStats,
  FollowedAreaItem,
  GeoJsonPolygonGeometry,
} from "./types";

const globalForAreas = globalThis as unknown as {
  koopsomFollowedAreasByUser?: Map<string, Map<string, FollowedAreaItem>>;
};

const SEEDED_PC4_1012_AREA: FollowedAreaItem = {
  id: "demo-area-pc4-1012",
  areaCode: "PC4-1012",
  level: "postcode4",
  name: "Postcode 1012",
  subtitle: "Postcode 4 · Amsterdam",
  parentCode: "GM0363",
  parentName: "Amsterdam",
  gemeenteCode: "GM0363",
  gemeenteName: "Amsterdam",
  centroidLngLat: [4.8952, 52.3736],
  bbox: [4.8886, 52.3672, 4.9046, 52.3822],
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [4.8888, 52.3688],
        [4.8926, 52.3672],
        [4.8975, 52.3682],
        [4.9022, 52.3735],
        [4.9046, 52.3788],
        [4.8992, 52.3822],
        [4.8938, 52.3792],
        [4.8898, 52.3746],
        [4.8888, 52.3688],
      ],
    ],
  },
  stats: {
    woningvoorraad: 6075,
    aantalInwoners: 9120,
  },
  followedAt: "2026-11-25T10:00:00.000Z",
};

function getDemoAreasMap(userId: string): Map<string, FollowedAreaItem> {
  if (!globalForAreas.koopsomFollowedAreasByUser) {
    globalForAreas.koopsomFollowedAreasByUser = new Map();
  }
  let userMap = globalForAreas.koopsomFollowedAreasByUser.get(userId);
  if (!userMap) {
    userMap = new Map([[SEEDED_PC4_1012_AREA.areaCode, SEEDED_PC4_1012_AREA]]);
    globalForAreas.koopsomFollowedAreasByUser.set(userId, userMap);
  }
  return userMap;
}

function hasDatabase(): boolean {
  return Boolean(getRuntimeDatabaseUrl());
}

export async function listFollowedAreas(
  userId: string
): Promise<FollowedAreaItem[]> {
  if (hasDatabase()) {
    try {
      const rows = await prisma.followedArea.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
      });
      return rows.map((row) => ({
        id: row.id,
        areaCode: row.areaCode,
        level: row.areaLevel as AreaLevel,
        name: row.name,
        subtitle: row.subtitle,
        parentCode: row.parentCode,
        parentName: row.parentName,
        gemeenteCode: row.gemeenteCode,
        gemeenteName: row.gemeenteName,
        centroidLngLat: [row.centroidLng, row.centroidLat],
        bbox: row.bboxJson as [number, number, number, number],
        geometry: (row.geometryJson as GeoJsonPolygonGeometry | null) ?? null,
        stats: (row.statsJson as AreaStats) ?? {},
        followedAt: row.createdAt.toISOString(),
      }));
    } catch {
      // Graceful fallback als 0003_followed_areas migratie nog niet is uitgevoerd
    }
  }

  return Array.from(getDemoAreasMap(userId).values()).sort((a, b) =>
    b.followedAt.localeCompare(a.followedAt)
  );
}

export async function followArea(
  userId: string,
  area: Omit<AreaDetails, "breadcrumbs" | "linkedParcels">
): Promise<FollowedAreaItem> {
  const nowIso = new Date().toISOString();

  if (hasDatabase()) {
    try {
      await prisma.$executeRaw`
        INSERT INTO users (id, email, name, credits_balance, subscription_tier)
        VALUES (${userId}::uuid, ${`demo-${userId.slice(0, 8)}@koopsomradar.nl`}, 'Demo Gebruiker', 15, 'pro'::subscription_tier)
        ON CONFLICT (id) DO NOTHING
      `;

      const saved = await prisma.followedArea.upsert({
        where: {
          userId_areaCode: {
            userId,
            areaCode: area.areaCode,
          },
        },
        update: {
          name: area.name,
          subtitle: area.subtitle,
          parentCode: area.parentCode,
          parentName: area.parentName,
          gemeenteCode: area.gemeenteCode,
          gemeenteName: area.gemeenteName,
          centroidLng: area.centroidLngLat[0],
          centroidLat: area.centroidLngLat[1],
          bboxJson: area.bbox as unknown as Prisma.InputJsonValue,
          geometryJson: area.geometry
            ? (area.geometry as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          statsJson: area.stats as unknown as Prisma.InputJsonValue,
        },
        create: {
          userId,
          areaCode: area.areaCode,
          areaLevel: area.level,
          name: area.name,
          subtitle: area.subtitle,
          parentCode: area.parentCode,
          parentName: area.parentName,
          gemeenteCode: area.gemeenteCode,
          gemeenteName: area.gemeenteName,
          centroidLng: area.centroidLngLat[0],
          centroidLat: area.centroidLngLat[1],
          bboxJson: area.bbox as unknown as Prisma.InputJsonValue,
          geometryJson: area.geometry
            ? (area.geometry as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          statsJson: area.stats as unknown as Prisma.InputJsonValue,
        },
      });

      return {
        id: saved.id,
        areaCode: saved.areaCode,
        level: saved.areaLevel as AreaLevel,
        name: saved.name,
        subtitle: saved.subtitle,
        parentCode: saved.parentCode,
        parentName: saved.parentName,
        gemeenteCode: saved.gemeenteCode,
        gemeenteName: saved.gemeenteName,
        centroidLngLat: [saved.centroidLng, saved.centroidLat],
        bbox: saved.bboxJson as [number, number, number, number],
        geometry: (saved.geometryJson as GeoJsonPolygonGeometry | null) ?? null,
        stats: (saved.statsJson as AreaStats) ?? {},
        followedAt: saved.createdAt.toISOString(),
      };
    } catch {
      // Fallback naar in-memory store
    }
  }

  const map = getDemoAreasMap(userId);
  const existing = map.get(area.areaCode);
  const item: FollowedAreaItem = {
    id: existing?.id ?? crypto.randomUUID(),
    areaCode: area.areaCode,
    level: area.level,
    name: area.name,
    subtitle: area.subtitle,
    parentCode: area.parentCode,
    parentName: area.parentName,
    gemeenteCode: area.gemeenteCode,
    gemeenteName: area.gemeenteName,
    centroidLngLat: area.centroidLngLat,
    bbox: area.bbox,
    geometry: area.geometry,
    stats: area.stats,
    followedAt: existing?.followedAt ?? nowIso,
  };
  map.set(area.areaCode, item);
  return item;
}

export async function unfollowArea(
  userId: string,
  areaCode: string
): Promise<{ removed: boolean }> {
  if (hasDatabase()) {
    try {
      const res = await prisma.followedArea.deleteMany({
        where: { userId, areaCode },
      });
      return { removed: res.count > 0 };
    } catch {
      // Fallback naar in-memory store
    }
  }

  const map = getDemoAreasMap(userId);
  return { removed: map.delete(areaCode) };
}
