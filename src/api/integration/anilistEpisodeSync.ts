import { logger } from "@kitamersion/kita-logging";
import IndexedDB from "@/db/index";
import { IVideo } from "@/types/video";
import { IVideoTag } from "@/types/relationship";
import { ISeriesMapping } from "@/types/integrations/seriesMapping";
import { decideAnilistProgress } from "@/utils";

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";

// Mirrors src/graphql/mutation/setMediaListEntryByAnilistId.ts
const SYNC_MUTATION = `
  mutation SetMediaListEntryByAnilistId($mediaId: Int, $progress: Int, $status: MediaListStatus) {
    SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status) {
      id
    }
  }
`;

// Mirrors src/graphql/queries/getMediaById.ts, trimmed to the single field this needs.
const MEDIA_LIST_ENTRY_PROGRESS_QUERY = `
  query GetMediaListEntryProgress($mediaId: Int) {
    Media(id: $mediaId) {
      mediaListEntry {
        progress
      }
    }
  }
`;

export const anilistRequest = async (accessToken: string, query: string, variables: Record<string, unknown>) => {
  const response = await fetch(ANILIST_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ query, variables }),
  });

  const body = await response.json();
  if (!response.ok || body.errors) {
    throw new Error(`AniList request failed: ${JSON.stringify(body.errors ?? response.statusText)}`);
  }
  return body.data;
};

const saveMediaListEntry = async (accessToken: string, mediaId: number, progress: number, status: string): Promise<void> => {
  await anilistRequest(accessToken, SYNC_MUTATION, { mediaId, progress, status });
};

// Always fetched fresh right before deciding - a cached value would miss progress changed outside kita
// (manual AniList edits, other apps), which is exactly what the decision needs to respect.
const fetchAnilistProgress = async (accessToken: string, mediaId: number): Promise<number | null> => {
  const data = await anilistRequest(accessToken, MEDIA_LIST_ENTRY_PROGRESS_QUERY, { mediaId });
  const progress = data?.Media?.mediaListEntry?.progress;
  return typeof progress === "number" ? progress : null;
};

export type SyncEpisodeResult =
  | { status: "synced"; progress: number; video: IVideo; videoTag?: IVideoTag }
  | { status: "alreadyTracked"; anilistProgress: number; video: IVideo; videoTag?: IVideoTag }
  | { status: "skipped"; reason: string }
  | { status: "error"; message: string };

// Links the video to the mapping locally (AniList ids, artwork, ANILIST tag). Done whether or not
// anything was written to AniList, so an "already tracked" episode still shows as linked.
const writeBackLinkedVideo = async (
  video: IVideo,
  mapping: ISeriesMapping,
  episodeNumber: number
): Promise<{ video: IVideo; videoTag?: IVideoTag }> => {
  const tag = await IndexedDB.getTagByCode("ANILIST");
  const updatedVideo: IVideo = {
    ...video,
    watching_episode_number: episodeNumber,
    anilist_series_id: mapping.anilist_series_id,
    mal_series_id: mapping.mal_series_id,
    series_episode_number: mapping.total_episodes,
    series_season_year: mapping.season_year,
    background_cover_image: mapping.background_cover_image || video.background_cover_image,
    banner_image: mapping.banner_image || video.banner_image,
    updated_at: Date.now(),
    tags: tag?.id ? [tag.id] : video.tags,
  };
  await IndexedDB.updateVideoById(updatedVideo);

  let videoTag: IVideoTag | undefined;
  if (tag?.id) {
    videoTag = { id: self.crypto.randomUUID(), video_id: video.id, tag_id: tag.id, created_at: Date.now() };
    await IndexedDB.addVideoTag(videoTag);
  }
  return { video: updatedVideo, videoTag };
};

// The single place in the codebase that reads-or-writes AniList episode progress. Every caller
// (background auto-sync, the manual search-and-link flow, pending-review resolution) funnels
// through here so a fix to the sync/reconciliation logic only has to happen once. See
// decideAnilistProgress for when Crunchyroll's episode number wins over AniList's progress.
export const syncEpisodeToAnilist = async (video: IVideo, mapping: ISeriesMapping, accessToken: string): Promise<SyncEpisodeResult> => {
  const mediaId = mapping.anilist_series_id;
  const localEpisode = video.watching_episode_number;
  if (!mediaId) return { status: "skipped", reason: "mapping has no anilist_series_id" };
  if (!localEpisode) return { status: "skipped", reason: "video has no watching_episode_number" };

  let anilistProgress: number | null;
  try {
    anilistProgress = await fetchAnilistProgress(accessToken, mediaId);
  } catch (error) {
    // Without AniList's current progress any write could move it backwards, so don't guess.
    logger.error(`[anilist-episode-sync] failed to fetch AniList progress for "${video.series_title}" (media ${mediaId}): ${error}`);
    return { status: "skipped", reason: "could not fetch current AniList progress" };
  }

  try {
    const decision = decideAnilistProgress({
      localEpisode,
      localSeasonNumber: video.watching_season_number,
      anilistProgress,
      totalEpisodes: mapping.total_episodes,
    });

    if (decision.action === "skip") {
      const linked = await writeBackLinkedVideo(video, mapping, localEpisode);
      logger.info(
        `[anilist-episode-sync] skipped "${video.series_title}" episode ${localEpisode}: ${decision.reason} (AniList at ${anilistProgress})`
      );
      return { status: "alreadyTracked", anilistProgress: anilistProgress ?? localEpisode, ...linked };
    }

    const progress = decision.progress;
    const status = progress === mapping.total_episodes ? "COMPLETED" : "CURRENT";
    await saveMediaListEntry(accessToken, mediaId, progress, status);

    const linked = await writeBackLinkedVideo(video, mapping, progress);
    logger.info(`[anilist-episode-sync] synced "${video.series_title}" (episode ${progress}) to AniList`);
    return { status: "synced", progress, ...linked };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[anilist-episode-sync] error syncing "${video.series_title}": ${message}`);
    return { status: "error", message };
  }
};
