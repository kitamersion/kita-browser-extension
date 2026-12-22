import { getSupabaseClient } from "./supabaseClient";
import { SyncRow } from "@/types/integrations/sync";
import { generateUniqueCode } from "@/utils";

export type TombstoneTable = "videos" | "tags" | "auto_tags" | "video_tags";

// row is the full remote row (select "*"), so the list can show titles and counts without a second read.
export type Tombstone = { table: TombstoneTable; row: SyncRow };

export type DeletionGroup = {
  id: string;
  deletedAt: number;
  counts: Record<TombstoneTable, number>;
  sampleTitles: string[];
  tombstones: Tombstone[];
};

// A bulk delete stamps each row with its own Date.now() a few ms apart; this gap is wide enough to
// keep one bulk delete together while still separating deletions the user made at different times.
export const DELETION_GROUP_GAP_MS = 60_000;

// Matches the cutoff in purge_expired_tombstones (supabase/migrations/0007_account_retention.sql).
export const TOMBSTONE_RETENTION_DAYS = 30;

const TOMBSTONE_TABLES: TombstoneTable[] = ["videos", "tags", "auto_tags", "video_tags"];

// Same as syncEngine's PAGE_SIZE: PostgREST silently truncates at max_rows, so reads page explicitly.
const PAGE_SIZE = 1000;

const SAMPLE_TITLE_LIMIT = 3;

const fetchTableTombstones = async (table: TombstoneTable): Promise<{ rows: SyncRow[]; error?: string }> => {
  const rows: SyncRow[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await getSupabaseClient()
      .from(table)
      .select("*")
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: true })
      // deleted_at ties by the hundred within a bulk delete; without a unique tiebreaker, offset paging
      // can return a row on two pages or skip it entirely.
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) return { rows: [], error: error.message };

    const page = (data ?? []) as SyncRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows };
  }
};

// RLS scopes every read to the signed-in user, so no user_id filter is needed here.
export const fetchTombstones = async (): Promise<{ tombstones: Tombstone[]; error?: string }> => {
  const tombstones: Tombstone[] = [];

  for (const table of TOMBSTONE_TABLES) {
    const { rows, error } = await fetchTableTombstones(table);
    if (error) return { tombstones: [], error };
    tombstones.push(...rows.map((row) => ({ table, row })));
  }

  return { tombstones };
};

const buildGroup = (tombstones: Tombstone[]): DeletionGroup => {
  const deletedAt = tombstones[0].row.deleted_at as number;
  const counts: Record<TombstoneTable, number> = { videos: 0, tags: 0, auto_tags: 0, video_tags: 0 };
  for (const { table } of tombstones) counts[table]++;

  const sampleTitles = tombstones
    .filter(({ table }) => table === "videos")
    .slice(0, SAMPLE_TITLE_LIMIT)
    .map(({ row }) => row.video_title as string);

  return { id: String(deletedAt), deletedAt, counts, sampleTitles, tombstones };
};

export const groupTombstones = (tombstones: Tombstone[], gapMs = DELETION_GROUP_GAP_MS): DeletionGroup[] => {
  const sorted = [...tombstones].sort((a, b) => (a.row.deleted_at as number) - (b.row.deleted_at as number));
  const groups: Tombstone[][] = [];

  for (const tombstone of sorted) {
    const current = groups[groups.length - 1];
    const previous = current?.[current.length - 1];
    if (previous && (tombstone.row.deleted_at as number) - (previous.row.deleted_at as number) <= gapMs) {
      current.push(tombstone);
    } else {
      groups.push([tombstone]);
    }
  }

  return groups.map(buildGroup).reverse();
};

export type RestoreResult = { restored: number; skipped: number; error?: string };

// Mirrors the fallback addTag (and the importer, src/api/importer/index.ts) derive when a tag has no
// code. A tombstoned tag's code was cleared on delete, so this is the only way to get one back.
export const tagCodeFromName = (name: string): string => name.toUpperCase().replace(/ /g, "_");

// Natural keys a restored row has to get back (cleared on tombstone) and must not collide with a live
// row on: the remote partial unique indexes (0009) reject a second live videos.unique_code/tags.code,
// and a duplicate auto_tags.origin would collide on the local unique index on the next pull.
const NATURAL_KEYS: Record<Exclude<TombstoneTable, "video_tags">, { column: string; derive: (row: SyncRow) => string }> = {
  tags: { column: "code", derive: (row) => tagCodeFromName(row.name as string) },
  videos: { column: "unique_code", derive: (row) => generateUniqueCode(row.video_title as string, row.origin as string) },
  auto_tags: { column: "origin", derive: (row) => row.origin as string },
};

const fetchLiveKeys = async (table: TombstoneTable, column: string): Promise<{ keys: Set<string>; error?: string }> => {
  const keys = new Set<string>();

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await getSupabaseClient()
      .from(table)
      .select(column)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) return { keys, error: error.message };

    const page = (data ?? []) as unknown as Record<string, unknown>[];
    for (const row of page) {
      const key = row[column];
      if (typeof key === "string" && key.length > 0) keys.add(key);
    }
    if (page.length < PAGE_SIZE) return { keys };
  }
};

// PostgREST builds `.in()` into the URL, so ids go in chunks that keep it well under length limits.
const ID_CHUNK_SIZE = 100;

// Per-row updates are independent requests; a small batch keeps a large restore quick without
// flooding the connection.
const ROW_UPDATE_CONCURRENCY = 20;

const updateIdsInChunks = async (table: TombstoneTable, ids: string[], patch: Record<string, unknown>): Promise<string | undefined> => {
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const { error } = await getSupabaseClient()
      .from(table)
      .update(patch)
      .in("id", ids.slice(i, i + ID_CHUNK_SIZE));
    if (error) return error.message;
  }
  return undefined;
};

const updateRowsIndividually = async (table: TombstoneTable, patches: { id: string; patch: Record<string, unknown> }[]) => {
  for (let i = 0; i < patches.length; i += ROW_UPDATE_CONCURRENCY) {
    const results = await Promise.all(
      patches.slice(i, i + ROW_UPDATE_CONCURRENCY).map(({ id, patch }) => getSupabaseClient().from(table).update(patch).eq("id", id))
    );
    const failed = results.find(({ error }) => error);
    if (failed?.error) return failed.error.message;
  }
  return undefined;
};

// A plain UPDATE, never an upsert: every row being restored already exists as a tombstone, and an
// INSERT ... ON CONFLICT fires the BEFORE INSERT quota trigger (0003/0007) first, charging each row's
// full size against the user's quota even though only a few bytes actually change. Parents go
// before video_tags so a restored link never points at a row that is still tombstoned.
export const restoreDeletionGroup = async (group: DeletionGroup, allTombstones: Tombstone[]): Promise<RestoreResult> => {
  const now = Date.now();
  const restoredIds = new Set<string>();
  let restored = 0;
  let skipped = 0;

  for (const table of ["tags", "videos", "auto_tags"] as const) {
    const candidates = group.tombstones.filter((t) => t.table === table);
    if (candidates.length === 0) continue;

    const { column, derive } = NATURAL_KEYS[table];
    const { keys: takenKeys, error: keysError } = await fetchLiveKeys(table, column);
    if (keysError) return { restored, skipped, error: keysError };

    // Newest first, so when two tombstones regenerate the same key the most recently edited one wins.
    // The same row fetched twice shares its own key, so this also drops repeats from paging.
    const newestFirst = [...candidates].sort((a, b) => b.row.updated_at - a.row.updated_at);
    const patches: { id: string; patch: Record<string, unknown> }[] = [];
    for (const { row } of newestFirst) {
      const key = derive(row);
      if (takenKeys.has(key)) {
        if (!patches.some((p) => p.id === row.id)) skipped++;
        continue;
      }
      takenKeys.add(key);
      patches.push({ id: row.id, patch: { [column]: key, deleted_at: null, updated_at: now } });
    }

    const updateError = await updateRowsIndividually(table, patches);
    if (updateError) return { restored, skipped, error: updateError };
    patches.forEach(({ id }) => restoredIds.add(id));
    restored += patches.length;
  }

  const deadIds = new Set(
    allTombstones.filter((t) => (t.table === "videos" || t.table === "tags") && !restoredIds.has(t.row.id)).map((t) => t.row.id)
  );
  const linkIds = new Set<string>();
  for (const { row } of group.tombstones.filter((t) => t.table === "video_tags")) {
    if (linkIds.has(row.id)) continue;
    if (deadIds.has(row.video_id as string) || deadIds.has(row.tag_id as string)) {
      skipped++;
      continue;
    }
    linkIds.add(row.id);
  }

  const linksError = await updateIdsInChunks("video_tags", [...linkIds], { deleted_at: null, updated_at: now });
  if (linksError) return { restored, skipped, error: linksError };
  restored += linkIds.size;

  return { restored, skipped };
};
