jest.mock("@/api/anilistCache", () => ({ clearExpiredCache: jest.fn().mockResolvedValue(0) }));

import { clearExpiredCache } from "@/api/anilistCache";
import { CACHE_CLEANUP_ALARM_NAME, CACHE_CLEANUP_INTERVAL_MINUTES, initCacheCleanupAlarm } from "./cacheCleanupAlarm";

describe("initCacheCleanupAlarm", () => {
  let alarmListener: (alarm: { name: string }) => void;

  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).chrome = {
      alarms: {
        create: jest.fn(),
        onAlarm: { addListener: jest.fn((cb) => (alarmListener = cb)) },
      },
    };
  });

  test("clears expired cache immediately on startup", async () => {
    await initCacheCleanupAlarm();
    expect(clearExpiredCache).toHaveBeenCalledTimes(1);
  });

  test("registers an hourly periodic alarm", async () => {
    await initCacheCleanupAlarm();
    expect(CACHE_CLEANUP_INTERVAL_MINUTES).toBe(60);
    expect(chrome.alarms.create).toHaveBeenCalledWith(CACHE_CLEANUP_ALARM_NAME, { periodInMinutes: 60 });
  });

  test("clears expired cache when the cleanup alarm fires", async () => {
    await initCacheCleanupAlarm();
    (clearExpiredCache as jest.Mock).mockClear();

    alarmListener({ name: CACHE_CLEANUP_ALARM_NAME });

    expect(clearExpiredCache).toHaveBeenCalledTimes(1);
  });

  test("ignores unrelated alarms", async () => {
    await initCacheCleanupAlarm();
    (clearExpiredCache as jest.Mock).mockClear();

    alarmListener({ name: "kita-cross-device-sync" });

    expect(clearExpiredCache).not.toHaveBeenCalled();
  });

  test("does not throw when the startup cleanup fails", async () => {
    (clearExpiredCache as jest.Mock).mockRejectedValueOnce(new Error("db closed"));
    await expect(initCacheCleanupAlarm()).resolves.toBeUndefined();
    expect(chrome.alarms.create).toHaveBeenCalled();
  });
});
