import { format } from "date-fns";
import { SHA256 } from "crypto-js";
import { IVideo, SiteKey } from "@/types/video";
import { AnilistAuth } from "@/types/integrations/anilist";
import { ISeriesMapping, ISeriesSearchResult, SourcePlatform } from "@/types/integrations/seriesMapping";

const SETTINGS_PAGE_NAME = "settings.html";
const STATISTICS_PAGE_NAME = "statistics.html";

// original H M S formatter used across the app and tests
export const formatDuration = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return `0h 0m 0s`;

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
};

// human-friendly compact formatter for long durations (used for "All Time")
export const formatDurationHuman = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return `0s`;

  const MIN = 60;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const MONTH = 30 * DAY; // approximation
  const YEAR = 365 * DAY; // approximation

  // For very large durations, use smarter rounding
  if (seconds >= YEAR) {
    const years = seconds / YEAR;
    if (years >= 2) {
      return `${Math.round(years)}y`; // "3y" instead of "3y 2mo" for clarity
    }
    const months = Math.floor((seconds % YEAR) / MONTH);
    return months > 0 ? `${Math.floor(years)}y ${months}mo` : `${Math.floor(years)}y`;
  }

  if (seconds >= MONTH) {
    const months = Math.floor(seconds / MONTH);
    const weeks = Math.floor((seconds % MONTH) / WEEK);
    return weeks > 0 ? `${months}mo ${weeks}w` : `${months}mo`;
  }

  // For weeks, prefer days if it's more natural (e.g., "10d" vs "1w 3d")
  if (seconds >= WEEK) {
    const totalDays = Math.floor(seconds / DAY);
    if (totalDays <= 13) {
      // Less than 2 weeks, show in days
      return `${totalDays}d`;
    }
    const weeks = Math.floor(seconds / WEEK);
    const days = Math.floor((seconds % WEEK) / DAY);
    return days > 0 ? `${weeks}w ${days}d` : `${weeks}w`;
  }

  if (seconds >= DAY) {
    const days = Math.floor(seconds / DAY);
    const hours = Math.floor((seconds % DAY) / HOUR);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }

  if (seconds >= HOUR) {
    const hours = Math.floor(seconds / HOUR);
    const minutes = Math.floor((seconds % HOUR) / MIN);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }

  if (seconds >= MIN) {
    const minutes = Math.floor(seconds / MIN);
    const remainingSeconds = Math.floor(seconds % MIN);
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
  }

  return `${Math.floor(seconds)}s`;
};

// Decomposes a duration in seconds into [hours, minutes, seconds] directly, independent of
// formatDuration's display string (which omits seconds entirely) — an editable h/m/s form needs
// the real value, not a round-trip through a string meant for read-only display.
export const secondsToHms = (totalSeconds: number): [number, number, number] => {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return [hours, minutes, seconds];
};

export const convertToSeconds = (time: string) => {
  const timeParts = time.split(" ");
  const hours = parseInt(timeParts[0]) * 3600;
  const minutes = parseInt(timeParts[1]) * 60;
  const seconds = parseInt(timeParts[2]);

  return hours + minutes + seconds;
};

export const formatTimestamp = (timestamp: number) => {
  return format(new Date(timestamp), "yyyy-MM-dd");
};

const createTab = (url: string) => {
  return new Promise((resolve, reject) => {
    chrome.tabs.create({ url }, (tab) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(tab);
    });
  });
};

const pageNaginator = async (page: string) => {
  const settingsUrl = chrome.runtime.getURL(`/${page}`);
  await createTab(settingsUrl);
};

export const settingsNavigation = async () => await pageNaginator(SETTINGS_PAGE_NAME);
export const statisticsNavigation = async () => await pageNaginator(STATISTICS_PAGE_NAME);

export const generateUniqueCode = (video_title: string, origin: string): string => {
  const hash = SHA256(video_title + origin);

  return hash.toString();
};

export const filterVideos = (videos: IVideo[], date: Date): IVideo[] => {
  const now = date.getTime();
  return videos.filter((video) => video.created_at > now);
};

type DateFromNow = "FUTURE" | "PAST";
export const getDateFromNow = (days: number, from: DateFromNow = "PAST") => {
  const now = new Date();
  if (from === "FUTURE") {
    now.setDate(now.getDate() + days);
    return now;
  }
  now.setDate(now.getDate() - days);
  return now;
};

export const randomOffset = (min = 1000, max = 5000) => Math.floor(Math.random() * (max - min + 1)) + min;

export const hasReachedWatchThreshold = (currentTime: number, duration: number, percentage: number): boolean => {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  return (currentTime / duration) * 100 >= percentage;
};

const SITE_KEY_TO_SOURCE_PLATFORM: Partial<Record<SiteKey, SourcePlatform>> = {
  [SiteKey.CRUNCHYROLL]: "crunchyroll",
  [SiteKey.YOUTUBE]: "youtube",
  [SiteKey.YOUTUBE_MUSIC]: "youtube",
};

export const mapSiteKeyToSourcePlatform = (siteKey: SiteKey): SourcePlatform | undefined => SITE_KEY_TO_SOURCE_PLATFORM[siteKey];

// Shared by the on-page pending-review banner and the popup teaser so both
// surfaces describe the same pending AniList series list identically.
export const formatPendingSeriesSummary = (titles: string[], maxShown = 2): string => {
  if (titles.length === 0) return "";
  if (titles.length === 1) return titles[0];

  if (titles.length <= maxShown + 1) {
    const allButLast = titles.slice(0, -1);
    const last = titles[titles.length - 1];
    return allButLast.length === 1 ? `${allButLast[0]} and ${last}` : `${allButLast.join(", ")}, and ${last}`;
  }

  const shown = titles.slice(0, maxShown);
  const remaining = titles.length - maxShown;
  return shown.length === 1 ? `${shown[0]} and ${remaining} more` : `${shown.join(", ")}, and ${remaining} more`;
};

// AniList search results are only auto-applied when a season year lines up exactly;
// anything else (including a single ambiguous result) needs a human to confirm.
export const pickAutoMatch = (results: ISeriesSearchResult[], seasonYear?: number): ISeriesSearchResult | undefined => {
  if (seasonYear === undefined) return undefined;
  return results.find((result) => result.seasonYear === seasonYear);
};

export type AnilistProgressDecision = { action: "write"; progress: number } | { action: "skip"; reason: string };

// Decides what (if anything) to write to AniList for a newly-watched episode. The episode number
// Crunchyroll shows is trusted when it is Season 1 (or no season was captured) and within the
// media's total - then it wins, so episodes watched off-extension (e.g. the mobile app) are caught
// up to, and an AniList entry already ahead of it (e.g. bumped manually) is left alone. Later
// seasons/parts restart Crunchyroll's numbering (Dragon Ball Z "Part 2, E1") while AniList keeps one
// linear count, so for those the local number only means "a new episode happened" and AniList is
// advanced by one - unless it exactly matches AniList (a rewatch). AniList is never moved backwards,
// and every write is clamped to the total episode count when known.
export const decideAnilistProgress = ({
  localEpisode,
  localSeasonNumber,
  anilistProgress,
  totalEpisodes,
}: {
  localEpisode: number;
  localSeasonNumber?: number;
  anilistProgress: number | null;
  totalEpisodes?: number | null;
}): AnilistProgressDecision => {
  const clamp = (progress: number) => (typeof totalEpisodes === "number" ? Math.min(progress, totalEpisodes) : progress);
  const write = (progress: number): AnilistProgressDecision => ({ action: "write", progress: clamp(progress) });
  const alreadyTracked: AnilistProgressDecision = { action: "skip", reason: "already tracked on AniList" };

  if (anilistProgress === null) return write(localEpisode);

  const trusted =
    (localSeasonNumber === undefined || localSeasonNumber === 1) && (typeof totalEpisodes !== "number" || localEpisode <= totalEpisodes);
  if (trusted) return localEpisode > anilistProgress ? write(localEpisode) : alreadyTracked;

  return localEpisode === anilistProgress ? alreadyTracked : write(anilistProgress + 1);
};

const SETTINGS_SECTION_IDS = new Set([
  "integration",
  "autotrack",
  "tags",
  "mappings",
  "logs",
  "general",
  "anilist",
  "anilist-search",
  "saved-videos",
  "sync",
  "danger-zone",
  "cache",
  "storage",
]);

export const getSettingsSectionFromSearch = (search: string): string => {
  const tab = new URLSearchParams(search).get("tab");
  return tab && SETTINGS_SECTION_IDS.has(tab) ? tab : "integration";
};

export type AnilistAutoSyncDecision =
  | { action: "skip"; reason: string }
  | { action: "sync"; mapping: ISeriesMapping }
  | { action: "createMappingAndSync"; match: ISeriesSearchResult }
  | { action: "queuePending"; results: ISeriesSearchResult[] };

// Pure decision core for background auto-sync, kept separate from the actual
// network/storage I/O so every branch (including the "don't pile up duplicate
// pending reviews for the same series" case) can be tested without mocking fetch.
export const decideAnilistAutoSyncAction = ({
  autoSyncEnabled,
  hasAuthToken,
  existingMapping,
  hasPendingForSeries,
  searchResults,
  seasonYear,
}: {
  autoSyncEnabled: boolean;
  hasAuthToken: boolean;
  existingMapping: ISeriesMapping | null;
  hasPendingForSeries: boolean;
  searchResults: ISeriesSearchResult[] | null;
  seasonYear?: number;
}): AnilistAutoSyncDecision => {
  if (!autoSyncEnabled) return { action: "skip", reason: "auto-sync disabled for this source" };
  if (!hasAuthToken) return { action: "skip", reason: "anilist not connected" };
  if (existingMapping) return { action: "sync", mapping: existingMapping };
  if (hasPendingForSeries) return { action: "skip", reason: "already queued for review" };

  if (!searchResults || searchResults.length === 0) {
    return { action: "skip", reason: "no anilist search results" };
  }

  const autoMatch = pickAutoMatch(searchResults, seasonYear);
  if (autoMatch) return { action: "createMappingAndSync", match: autoMatch };

  return { action: "queuePending", results: searchResults };
};

// AniList access tokens are valid for 1 year with no refresh support, and their implicit
// grant redirect only guarantees `access_token` in the fragment (no expires_in/token_type).
const ANILIST_TOKEN_LIFETIME_SECONDS = 31536000;

export const parseAnilistAuthFromRedirectUrl = (redirectUrl: string): AnilistAuth | null => {
  const url = new URL(redirectUrl);
  const params = new URLSearchParams(url.hash.substring(1)); // remove leading '#'

  const accessToken = params.get("access_token");
  if (!accessToken) {
    return null;
  }

  const expiresIn = params.get("expires_in");
  const tokenType = params.get("token_type");

  return {
    access_token: accessToken,
    token_type: tokenType ?? "Bearer",
    expires_in: expiresIn ? parseInt(expiresIn) : ANILIST_TOKEN_LIFETIME_SECONDS,
    issued_at: Date.now(),
  };
};

// @todo write tests
export const generateRandomString = (length: number): string => {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  for (let i = 0; i < length; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
};
