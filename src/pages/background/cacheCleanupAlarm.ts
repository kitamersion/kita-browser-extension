import { logger } from "@kitamersion/kita-logging";
import { clearExpiredCache } from "@/api/anilistCache";

export const CACHE_CLEANUP_ALARM_NAME = "kita-anilist-cache-cleanup";
export const CACHE_CLEANUP_INTERVAL_MINUTES = 60;

// Expired AniList cache rows (search pages especially) are never read again, so they'd otherwise
// pile up in IndexedDB. Purge them whenever the service worker starts and then hourly.
const purgeExpiredCache = async (): Promise<void> => {
  try {
    const removedCount = await clearExpiredCache();
    if (removedCount > 0) logger.info(`[cache-cleanup] removed ${removedCount} expired AniList cache entries`);
  } catch (error) {
    logger.error(`[cache-cleanup] failed to remove expired AniList cache: ${error}`);
  }
};

export const initCacheCleanupAlarm = async (): Promise<void> => {
  chrome.alarms.create(CACHE_CLEANUP_ALARM_NAME, { periodInMinutes: CACHE_CLEANUP_INTERVAL_MINUTES });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== CACHE_CLEANUP_ALARM_NAME) return;
    purgeExpiredCache();
  });

  await purgeExpiredCache();
};
