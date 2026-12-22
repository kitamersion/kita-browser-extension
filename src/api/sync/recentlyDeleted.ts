import { getSupabaseClient } from "./supabaseClient";
import { SyncRow } from "@/types/integrations/sync";

export type TombstoneTable = "videos" | "tags" | "auto_tags" | "video_tags";

// row is the full remote row (select "*"), so a restore can upsert it back without a second read.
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
