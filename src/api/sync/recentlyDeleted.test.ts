jest.mock("./supabaseClient", () => ({ getSupabaseClient: jest.fn() }));

import { getSupabaseClient } from "./supabaseClient";
import { generateUniqueCode } from "@/utils";
import {
  DELETION_GROUP_GAP_MS,
  DeletionGroup,
  fetchTombstones,
  groupTombstones,
  restoreDeletionGroup,
  Tombstone,
  TombstoneTable,
} from "./recentlyDeleted";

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
      // deleted_at ties by the hundred in a bulk delete, so paging needs a unique tiebreaker.
      expect(builder.order.mock.calls.map(([column]) => column)).toEqual(["deleted_at", "id"]);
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

describe("restoreDeletionGroup", () => {
  const NOW = 5_000_000;
  let writeOrder: string[];

  // Builder for restore: live-key reads go select -> is -> order -> range; writes go update -> eq/in.
  // Each write is recorded as { id, ...patch } so tests can assert exactly what was sent per row.
  const restoreTableMock = (table: string, { live = [], writeError }: { live?: Record<string, unknown>[]; writeError?: string } = {}) => {
    let pageIndex = 0;
    const writes: Record<string, unknown>[] = [];
    const result = () => {
      if (writeOrder[writeOrder.length - 1] !== table) writeOrder.push(table);
      return Promise.resolve({ error: writeError ? { message: writeError } : null });
    };
    const builder: {
      select: jest.Mock;
      is: jest.Mock;
      order: jest.Mock;
      range: jest.Mock;
      update: jest.Mock;
      upsert: jest.Mock;
      writes: Record<string, unknown>[];
    } = {
      select: jest.fn(() => builder),
      is: jest.fn(() => builder),
      order: jest.fn(() => builder),
      range: jest.fn().mockImplementation(() => Promise.resolve({ data: pageIndex++ === 0 ? live : [], error: null })),
      update: jest.fn((patch: Record<string, unknown>) => ({
        eq: jest.fn((_column: string, id: string) => {
          writes.push({ id, ...patch });
          return result();
        }),
        in: jest.fn((_column: string, ids: string[]) => {
          ids.forEach((id) => writes.push({ id, ...patch }));
          return result();
        }),
      })),
      upsert: jest.fn(),
      writes,
    };
    return builder;
  };

  const restoreClient = (overrides: Partial<Record<TombstoneTable, ReturnType<typeof restoreTableMock>>> = {}) => {
    const tables = {
      videos: overrides.videos ?? restoreTableMock("videos"),
      tags: overrides.tags ?? restoreTableMock("tags"),
      auto_tags: overrides.auto_tags ?? restoreTableMock("auto_tags"),
      video_tags: overrides.video_tags ?? restoreTableMock("video_tags"),
    };
    (getSupabaseClient as jest.Mock).mockReturnValue({ from: (name: TombstoneTable) => tables[name] });
    return tables;
  };

  const written = (builder: ReturnType<typeof restoreTableMock>) => builder.writes;

  const video = (id: string, deletedAt: number, title = `Title ${id}`, origin = "https://crunchyroll.com") =>
    tombstone("videos", id, deletedAt, { video_title: title, origin, unique_code: null, user_id: "u1" });

  beforeEach(() => {
    jest.clearAllMocks();
    writeOrder = [];
    jest.spyOn(Date, "now").mockReturnValue(NOW);
  });

  afterEach(() => jest.restoreAllMocks());

  test("restores tags, then videos, then links, clearing deleted_at and regenerating natural keys", async () => {
    const tables = restoreClient();
    const all = [
      video("v1", 1_000, "Ep 1"),
      video("v2", 1_001, "Ep 2"),
      tombstone("tags", "t1", 1_002, { name: "my tag", code: null }),
      tombstone("video_tags", "vt1", 1_003, { video_id: "v1", tag_id: "t1" }),
    ];
    const [group] = groupTombstones(all);

    const result = await restoreDeletionGroup(group, all);

    expect(result).toEqual({ restored: 4, skipped: 0 });
    expect(writeOrder).toEqual(["tags", "videos", "video_tags"]);
    const allWritten = [...written(tables.tags), ...written(tables.videos), ...written(tables.video_tags)];
    expect(allWritten.every((row) => row.deleted_at === null && row.updated_at === NOW)).toBe(true);
    expect(written(tables.videos).map((row) => row.unique_code)).toEqual(
      expect.arrayContaining([generateUniqueCode("Ep 1", "https://crunchyroll.com"), generateUniqueCode("Ep 2", "https://crunchyroll.com")])
    );
    expect(written(tables.videos)[0]).toEqual({
      id: expect.any(String),
      deleted_at: null,
      updated_at: NOW,
      unique_code: expect.any(String),
    });
    expect(tables.videos.upsert).not.toHaveBeenCalled();
    expect(written(tables.tags)[0].code).toBe("MY_TAG");
  });

  test("skips a video whose regenerated unique_code already belongs to a live row", async () => {
    const liveCode = generateUniqueCode("Ep 1", "https://crunchyroll.com");
    const tables = restoreClient({ videos: restoreTableMock("videos", { live: [{ unique_code: liveCode }] }) });
    const all = [video("v1", 1_000, "Ep 1"), video("v2", 1_001, "Ep 2")];

    const result = await restoreDeletionGroup(groupTombstones(all)[0], all);

    expect(result).toEqual({ restored: 1, skipped: 1 });
    expect(written(tables.videos).map((row) => row.id)).toEqual(["v2"]);
  });

  test("restores only the newest of two tombstones that regenerate the same key", async () => {
    const tables = restoreClient();
    const older = video("old", 1_000, "Ep 1");
    const newer = video("new", 1_001, "Ep 1");
    newer.row.updated_at = 2_000;
    const all = [older, newer];

    const result = await restoreDeletionGroup(groupTombstones(all)[0], all);

    expect(result).toEqual({ restored: 1, skipped: 1 });
    expect(written(tables.videos).map((row) => row.id)).toEqual(["new"]);
  });

  test("skips an auto-tag rule whose origin already has a live rule", async () => {
    const tables = restoreClient({ auto_tags: restoreTableMock("auto_tags", { live: [{ origin: "https://youtube.com" }] }) });
    const all = [tombstone("auto_tags", "a1", 1_000, { origin: "https://youtube.com", tags: [] })];

    const result = await restoreDeletionGroup(groupTombstones(all)[0], all);

    expect(result).toEqual({ restored: 0, skipped: 1 });
    expect(tables.auto_tags.writes).toHaveLength(0);
  });

  test("skips links whose tag stays deleted outside the group or whose video was skipped", async () => {
    const liveCode = generateUniqueCode("Ep 1", "https://crunchyroll.com");
    const tables = restoreClient({ videos: restoreTableMock("videos", { live: [{ unique_code: liveCode }] }) });
    const outsideTag = tombstone("tags", "t-outside", 1_000_000, { name: "elsewhere" });
    const inGroup = [
      video("v1", 1_000, "Ep 1"),
      video("v2", 1_001, "Ep 2"),
      tombstone("video_tags", "vt-skipped-video", 1_002, { video_id: "v1", tag_id: "t-live" }),
      tombstone("video_tags", "vt-dead-tag", 1_003, { video_id: "v2", tag_id: "t-outside" }),
      tombstone("video_tags", "vt-ok", 1_004, { video_id: "v2", tag_id: "t-live" }),
    ];
    const all = [...inGroup, outsideTag];
    const group = groupTombstones(all).find((g) => g.tombstones.some((t) => t.row.id === "v1")) as DeletionGroup;

    const result = await restoreDeletionGroup(group, all);

    expect(written(tables.video_tags).map((row) => row.id)).toEqual(["vt-ok"]);
    expect(result).toEqual({ restored: 2, skipped: 3 });
  });

  test("stops and returns the error when a write fails, without restoring links", async () => {
    const tables = restoreClient({ videos: restoreTableMock("videos", { writeError: "quota exceeded" }) });
    const all = [video("v1", 1_000), tombstone("video_tags", "vt1", 1_001, { video_id: "v1", tag_id: "t1" })];

    const result = await restoreDeletionGroup(groupTombstones(all)[0], all);

    expect(result.error).toBe("quota exceeded");
    expect(tables.video_tags.writes).toHaveLength(0);
  });
});

describe("restoreDeletionGroup — duplicate rows", () => {
  test("restores a link fetched twice only once", async () => {
    const writes: string[][] = [];
    const builder: Record<string, jest.Mock> = {
      select: jest.fn(() => builder),
      is: jest.fn(() => builder),
      order: jest.fn(() => builder),
      range: jest.fn().mockResolvedValue({ data: [], error: null }),
      update: jest.fn(() => ({
        in: jest.fn((_column: string, ids: string[]) => {
          writes.push(ids);
          return Promise.resolve({ error: null });
        }),
        eq: jest.fn().mockResolvedValue({ error: null }),
      })),
    };
    (getSupabaseClient as jest.Mock).mockReturnValue({ from: () => builder });
    const link = tombstone("video_tags", "vt1", 1_000, { video_id: "v1", tag_id: "t1" });
    const all = [link, { ...link }];

    const result = await restoreDeletionGroup(groupTombstones(all)[0], all);

    expect(writes.flat()).toEqual(["vt1"]);
    expect(result).toEqual({ restored: 1, skipped: 0 });
  });
});
