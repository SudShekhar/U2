export const STATS_STORAGE_KEY = 'u2_stats';

export interface U2Stats {
  transcripts_viewed: number;
  summaries_generated: number;
  summaries_failed: number;
  first_used: string | null;
  last_used: string | null;
  videos_seen: string[];
}

const DEFAULT_STATS: U2Stats = {
  transcripts_viewed: 0,
  summaries_generated: 0,
  summaries_failed: 0,
  first_used: null,
  last_used: null,
  videos_seen: []
};

function toSafeNonNegativeInt(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.floor(numeric));
}

function normalizeStats(value: unknown): U2Stats {
  const src = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const videosRaw = Array.isArray(src.videos_seen) ? src.videos_seen : [];
  const uniqueVideos: string[] = [];
  const seen = new Set<string>();
  for (const item of videosRaw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    uniqueVideos.push(trimmed);
    if (uniqueVideos.length >= 10_000) break;
  }

  return {
    transcripts_viewed: toSafeNonNegativeInt(src.transcripts_viewed),
    summaries_generated: toSafeNonNegativeInt(src.summaries_generated),
    summaries_failed: toSafeNonNegativeInt(src.summaries_failed),
    first_used: typeof src.first_used === 'string' && src.first_used.trim() ? src.first_used : null,
    last_used: typeof src.last_used === 'string' && src.last_used.trim() ? src.last_used : null,
    videos_seen: uniqueVideos
  };
}

function stampUsage(stats: U2Stats): U2Stats {
  const now = new Date().toISOString();
  return {
    ...stats,
    first_used: stats.first_used || now,
    last_used: now
  };
}

async function readStatsRaw(): Promise<U2Stats> {
  const storage = chrome?.storage?.local;
  if (!storage) return { ...DEFAULT_STATS };
  const data = await storage.get([STATS_STORAGE_KEY]);
  return normalizeStats(data[STATS_STORAGE_KEY]);
}

export async function ensureStatsInitialized(): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;
  const data = await storage.get([STATS_STORAGE_KEY]);
  if (data[STATS_STORAGE_KEY] === undefined) {
    await storage.set({ [STATS_STORAGE_KEY]: { ...DEFAULT_STATS } });
  }
}

export async function getStats(): Promise<U2Stats> {
  await ensureStatsInitialized();
  return readStatsRaw();
}

export async function trackTranscriptViewed(): Promise<void> {
  try {
    const storage = chrome?.storage?.local;
    if (!storage) return;
    const next = stampUsage(await readStatsRaw());
    next.transcripts_viewed += 1;
    await storage.set({ [STATS_STORAGE_KEY]: next });
  } catch {
    // silent
  }
}

export async function trackSummaryCompleted(videoId: string | null): Promise<void> {
  try {
    const storage = chrome?.storage?.local;
    if (!storage) return;
    const next = stampUsage(await readStatsRaw());
    next.summaries_generated += 1;
    const trimmedVideoId = (videoId || '').trim();
    if (trimmedVideoId && !next.videos_seen.includes(trimmedVideoId) && next.videos_seen.length < 10_000) {
      next.videos_seen.push(trimmedVideoId);
    }
    await storage.set({ [STATS_STORAGE_KEY]: next });
  } catch {
    // silent
  }
}

export async function trackSummaryFailed(): Promise<void> {
  try {
    const storage = chrome?.storage?.local;
    if (!storage) return;
    const next = stampUsage(await readStatsRaw());
    next.summaries_failed += 1;
    await storage.set({ [STATS_STORAGE_KEY]: next });
  } catch {
    // silent
  }
}
