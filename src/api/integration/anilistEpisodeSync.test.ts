import { syncEpisodeToAnilist } from "./anilistEpisodeSync";
import IndexedDB from "@/db/index";
import { IVideo, SiteKey } from "@/types/video";
import { ISeriesMapping } from "@/types/integrations/seriesMapping";

jest.mock("@/db/index", () => ({
  __esModule: true,
  default: {
    getAniListCache: jest.fn(),
    setAniListCache: jest.fn(),
    getTagByCode: jest.fn(),
    updateVideoById: jest.fn(),
    addVideoTag: jest.fn(),
  },
}));

const mockGetAniListCache = IndexedDB.getAniListCache as jest.Mock;
const mockSetAniListCache = IndexedDB.setAniListCache as jest.Mock;
const mockGetTagByCode = IndexedDB.getTagByCode as jest.Mock;
const mockUpdateVideoById = IndexedDB.updateVideoById as jest.Mock;
const mockAddVideoTag = IndexedDB.addVideoTag as jest.Mock;

const buildMapping = (overrides: Partial<ISeriesMapping> = {}): ISeriesMapping => ({
  id: "mapping-1",
  series_title: "Dragon Ball Z",
  normalized_title: "dragon ball z",
  source_platform: "crunchyroll",
  anilist_series_id: 813,
  total_episodes: 291,
  created_at: 0,
  updated_at: 0,
  expires_at: 0,
  user_confirmed: true,
  ...overrides,
});

const buildVideo = (overrides: Partial<IVideo> = {}): IVideo => ({
  id: "video-1",
  video_title: "Dragon Ball Z Episode 1",
  video_duration: 1000,
  video_url: "https://crunchyroll.com/watch/1",
  origin: SiteKey.CRUNCHYROLL,
  created_at: Date.now(),
  series_title: "Dragon Ball Z",
  watching_episode_number: 1,
  ...overrides,
});

describe("syncEpisodeToAnilist", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn();
    mockGetTagByCode.mockResolvedValue({ id: "tag-anilist" });
    mockUpdateVideoById.mockResolvedValue(undefined);
    mockAddVideoTag.mockResolvedValue(undefined);
  });

  test("skips when the mapping has no anilist_series_id", async () => {
    const result = await syncEpisodeToAnilist(buildVideo(), buildMapping({ anilist_series_id: undefined }), "token-123");
    expect(result).toEqual({ status: "skipped", reason: "mapping has no anilist_series_id" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("skips when the video has no watching_episode_number", async () => {
    const result = await syncEpisodeToAnilist(buildVideo({ watching_episode_number: undefined }), buildMapping(), "token-123");
    expect(result).toEqual({ status: "skipped", reason: "video has no watching_episode_number" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  const queueAnilistProgress = (progress: number | null) =>
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { Media: { mediaListEntry: progress === null ? null : { progress } } } }),
    });
  const queueSaveOk = () =>
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => ({ data: { SaveMediaListEntry: { id: 1 } } }) });
  const saveCallVariables = () => JSON.parse((global.fetch as jest.Mock).mock.calls[1][1].body).variables;

  test("jumps to the Crunchyroll episode when it is ahead of AniList, and writes the video back", async () => {
    queueAnilistProgress(5);
    queueSaveOk();

    const result = await syncEpisodeToAnilist(
      buildVideo({ watching_episode_number: 11, watching_season_number: 1 }),
      buildMapping({ total_episodes: 24 }),
      "token-123"
    );

    expect(result).toMatchObject({ status: "synced", progress: 11 });
    expect(saveCallVariables()).toMatchObject({ mediaId: 813, progress: 11, status: "CURRENT" });
    expect(mockUpdateVideoById).toHaveBeenCalledWith(expect.objectContaining({ watching_episode_number: 11, anilist_series_id: 813 }));
  });

  test("always fetches fresh AniList progress and never uses the cache", async () => {
    queueAnilistProgress(5);
    queueSaveOk();
    queueAnilistProgress(11);
    queueSaveOk();

    await syncEpisodeToAnilist(buildVideo({ id: "video-1", watching_episode_number: 11 }), buildMapping(), "token-123");
    await syncEpisodeToAnilist(buildVideo({ id: "video-2", watching_episode_number: 12 }), buildMapping(), "token-123");

    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect(mockGetAniListCache).not.toHaveBeenCalled();
    expect(mockSetAniListCache).not.toHaveBeenCalled();
  });

  test("skips the AniList write but links the video when AniList is already ahead", async () => {
    queueAnilistProgress(12);

    const result = await syncEpisodeToAnilist(
      buildVideo({ watching_episode_number: 10, watching_season_number: 1 }),
      buildMapping({ total_episodes: 24 }),
      "token-123"
    );

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: "alreadyTracked", anilistProgress: 12 });
    expect(mockUpdateVideoById).toHaveBeenCalledWith(
      expect.objectContaining({ watching_episode_number: 10, anilist_series_id: 813, tags: ["tag-anilist"] })
    );
  });

  test("advances one past AniList for a later Crunchyroll season", async () => {
    queueAnilistProgress(10);
    queueSaveOk();

    const result = await syncEpisodeToAnilist(
      buildVideo({ watching_episode_number: 1, watching_season_number: 3 }),
      buildMapping(),
      "token-123"
    );

    expect(result).toMatchObject({ status: "synced", progress: 11 });
    expect(saveCallVariables()).toMatchObject({ progress: 11 });
  });

  test("writes the local episode when AniList has no list entry", async () => {
    queueAnilistProgress(null);
    queueSaveOk();

    const result = await syncEpisodeToAnilist(buildVideo({ watching_episode_number: 5 }), buildMapping(), "token-123");

    expect(result).toMatchObject({ status: "synced", progress: 5 });
    expect(saveCallVariables()).toMatchObject({ progress: 5 });
  });

  test("sets status COMPLETED and clamps progress when it reaches the total episode count", async () => {
    queueAnilistProgress(290);
    queueSaveOk();

    const result = await syncEpisodeToAnilist(
      buildVideo({ watching_episode_number: 1, watching_season_number: 5 }),
      buildMapping({ total_episodes: 291 }),
      "token-123"
    );

    expect(result).toMatchObject({ status: "synced", progress: 291 });
    expect(saveCallVariables()).toMatchObject({ progress: 291, status: "COMPLETED" });
  });

  test("links the ANILIST tag when it exists locally", async () => {
    mockGetTagByCode.mockResolvedValue({ id: "tag-anilist" });
    queueAnilistProgress(0);
    queueSaveOk();

    const result = await syncEpisodeToAnilist(buildVideo(), buildMapping(), "token-123");

    expect(mockAddVideoTag).toHaveBeenCalledWith(expect.objectContaining({ video_id: "video-1", tag_id: "tag-anilist" }));
    expect(mockUpdateVideoById).toHaveBeenCalledWith(expect.objectContaining({ tags: ["tag-anilist"] }));
    // The returned videoTag must be the exact same object passed to addVideoTag - a caller that
    // re-publishes it (e.g. to refresh an open UI) must not create a second row under a new id.
    expect(result).toMatchObject({ videoTag: { video_id: "video-1", tag_id: "tag-anilist" } });
    expect(mockAddVideoTag.mock.calls[0][0].id).toBe((result as { videoTag?: { id: string } }).videoTag?.id);
  });

  test("does not link a tag or touch the video's tags when the ANILIST tag does not exist locally", async () => {
    mockGetTagByCode.mockResolvedValue(undefined);
    queueAnilistProgress(0);
    queueSaveOk();

    await syncEpisodeToAnilist(buildVideo({ tags: ["existing-tag"] }), buildMapping(), "token-123");

    expect(mockAddVideoTag).not.toHaveBeenCalled();
    expect(mockUpdateVideoById).toHaveBeenCalledWith(expect.objectContaining({ tags: ["existing-tag"] }));
  });

  test("skips without writing when the AniList progress lookup fails", async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, statusText: "rate limited", json: async () => ({}) });

    const result = await syncEpisodeToAnilist(buildVideo({ watching_episode_number: 5 }), buildMapping(), "token-123");

    expect(result).toEqual({ status: "skipped", reason: expect.stringContaining("AniList progress") });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockUpdateVideoById).not.toHaveBeenCalled();
  });

  test("returns an error result instead of throwing when the push to AniList fails", async () => {
    queueAnilistProgress(0);
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, statusText: "server error", json: async () => ({}) });

    const result = await syncEpisodeToAnilist(buildVideo({ watching_episode_number: 1 }), buildMapping(), "token-123");

    expect(result.status).toBe("error");
    expect(mockUpdateVideoById).not.toHaveBeenCalled();
  });
});
