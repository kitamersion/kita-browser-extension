jest.mock("./supabaseClient", () => ({ getSupabaseClient: jest.fn() }));

import { getSupabaseClient } from "./supabaseClient";
import { DELETION_GROUP_GAP_MS, fetchTombstones, groupTombstones, Tombstone, TombstoneTable } from "./recentlyDeleted";

const tombstone = (table: TombstoneTable, id: string, deletedAt: number, extra: Record<string, unknown> = {}): Tombstone => ({
  table,
  row: { id, updated_at: deletedAt, deleted_at: deletedAt, ...extra },
});

type TableMockOptions = { pages?: Record<string, unknown>[][]; error?: { message: string } };

// Mirrors the builder chain fetchTombstones uses: select -> not -> order -> range (awaited).
const tableMock = ({ pages = [[]], error }: TableMockOptions = {}) => {
  let pageIndex = 0;
  const builder: { select: jest.Mock; not: jest.Mock; order: jest.Mock; range: jest.Mock } = {
    select: jest.fn(() => builder),
    not: jest.fn(() => builder),
    order: jest.fn(() => builder),
    range: jest.fn().mockImplementation(() => {
      if (error) return Promise.resolve({ data: null, error });
      const page = pages[pageIndex] ?? [];
      pageIndex++;
      return Promise.resolve({ data: page, error: null });
    }),
  };
  return builder;
};

const clientWithTables = (tables: Record<string, ReturnType<typeof tableMock>>) => {
  const fallback: Record<string, ReturnType<typeof tableMock>> = {};
  return {
    from: (tableName: string) => {
      if (tables[tableName]) return tables[tableName];
      if (!fallback[tableName]) fallback[tableName] = tableMock();
      return fallback[tableName];
    },
  };
};

describe("groupTombstones", () => {
  test("puts rows deleted a few ms apart across tables into one group", () => {
    const groups = groupTombstones([
      tombstone("videos", "v1", 1_000),
      tombstone("video_tags", "vt1", 1_005),
      tombstone("videos", "v2", 1_010),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].counts).toEqual({ videos: 2, tags: 0, auto_tags: 0, video_tags: 1 });
    expect(groups[0].tombstones).toHaveLength(3);
  });

  test("splits rows more than the gap apart into separate groups, newest first", () => {
    const groups = groupTombstones([tombstone("videos", "old", 1_000), tombstone("videos", "new", 1_000 + DELETION_GROUP_GAP_MS + 1_000)]);

    expect(groups).toHaveLength(2);
    expect(groups[0].tombstones[0].row.id).toBe("new");
    expect(groups[1].tombstones[0].row.id).toBe("old");
  });

  test("keeps rows exactly the gap apart in the same group", () => {
    const groups = groupTombstones([tombstone("videos", "a", 1_000), tombstone("videos", "b", 1_000 + DELETION_GROUP_GAP_MS)]);

    expect(groups).toHaveLength(1);
  });

  test("uses the earliest deleted_at as the group's time and id, regardless of input order", () => {
    const groups = groupTombstones([tombstone("tags", "t1", 2_000), tombstone("tags", "t2", 1_500)]);

    expect(groups[0].deletedAt).toBe(1_500);
    expect(groups[0].id).toBe("1500");
  });

  test("takes at most 3 sample titles, from video rows only, in deletion order", () => {
    const groups = groupTombstones([
      tombstone("tags", "t1", 999, { name: "not a video" }),
      tombstone("videos", "v1", 1_000, { video_title: "One" }),
      tombstone("videos", "v2", 1_001, { video_title: "Two" }),
      tombstone("videos", "v3", 1_002, { video_title: "Three" }),
      tombstone("videos", "v4", 1_003, { video_title: "Four" }),
    ]);

    expect(groups[0].sampleTitles).toEqual(["One", "Two", "Three"]);
  });

  test("returns no groups for no tombstones", () => {
    expect(groupTombstones([])).toEqual([]);
  });
});

describe("fetchTombstones", () => {
  beforeEach(() => jest.clearAllMocks());

  test("reads only tombstoned rows from every synced table and tags each with its table", async () => {
    const videos = tableMock({ pages: [[{ id: "v1", updated_at: 1, deleted_at: 1 }]] });
    const tags = tableMock({ pages: [[{ id: "t1", updated_at: 2, deleted_at: 2 }]] });
    const autoTags = tableMock();
    const videoTags = tableMock();
    (getSupabaseClient as jest.Mock).mockReturnValue(clientWithTables({ videos, tags, auto_tags: autoTags, video_tags: videoTags }));

    const { tombstones, error } = await fetchTombstones();

    expect(error).toBeUndefined();
    for (const builder of [videos, tags, autoTags, videoTags]) {
      expect(builder.not).toHaveBeenCalledWith("deleted_at", "is", null);
    }
    expect(tombstones).toEqual(
      expect.arrayContaining([
        { table: "videos", row: { id: "v1", updated_at: 1, deleted_at: 1 } },
        { table: "tags", row: { id: "t1", updated_at: 2, deleted_at: 2 } },
      ])
    );
    expect(tombstones).toHaveLength(2);
  });

  test("pages past a full page until a short page arrives", async () => {
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ id: `v${i}`, updated_at: i, deleted_at: i }));
    const videos = tableMock({ pages: [fullPage, [{ id: "last", updated_at: 1001, deleted_at: 1001 }]] });
    (getSupabaseClient as jest.Mock).mockReturnValue(clientWithTables({ videos }));

    const { tombstones } = await fetchTombstones();

    expect(videos.range).toHaveBeenCalledTimes(2);
    expect(videos.range).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(tombstones).toHaveLength(1001);
  });

  test("returns the error and no rows when any table read fails", async () => {
    const tags = tableMock({ error: { message: "boom" } });
    (getSupabaseClient as jest.Mock).mockReturnValue(clientWithTables({ tags }));

    expect(await fetchTombstones()).toEqual({ tombstones: [], error: "boom" });
  });
});
