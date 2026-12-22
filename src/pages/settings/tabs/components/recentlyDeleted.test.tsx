import "@testing-library/jest-dom";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import RecentlyDeleted from "./recentlyDeleted";
import { useSyncContext } from "@/context/syncContext";
import { fetchTombstones, groupTombstones, restoreDeletionGroup, DeletionGroup } from "@/api/sync/recentlyDeleted";
import { runSync } from "@/api/sync/syncEngine";

const showToast = jest.fn();

jest.mock("@/context/syncContext");
jest.mock("@/context/toastNotificationContext", () => ({ useToastContext: () => ({ showToast }) }));
jest.mock("@/api/sync/syncEngine", () => ({ runSync: jest.fn() }));
jest.mock("@/api/sync/recentlyDeleted", () => ({
  TOMBSTONE_RETENTION_DAYS: 30,
  fetchTombstones: jest.fn(),
  groupTombstones: jest.fn(),
  restoreDeletionGroup: jest.fn(),
}));

const NOW = new Date("2026-12-22T10:30:28.000Z").getTime();

const bigGroup: DeletionGroup = {
  id: String(NOW),
  deletedAt: NOW,
  counts: { videos: 819, tags: 0, auto_tags: 0, video_tags: 760 },
  sampleTitles: ["Frieren Ep 12", "Dandadan Ep 3"],
  tombstones: [{ table: "videos", row: { id: "v1", updated_at: NOW, deleted_at: NOW } }],
};

const mockContext = (overrides: Record<string, unknown> = {}) => {
  const syncNow = jest.fn().mockResolvedValue(undefined);
  (useSyncContext as jest.Mock).mockReturnValue({ syncNow, isSyncing: false, isKitaSyncPaused: false, ...overrides });
  return syncNow;
};

describe("RecentlyDeleted", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
    (fetchTombstones as jest.Mock).mockResolvedValue({ tombstones: bigGroup.tombstones });
    (groupTombstones as jest.Mock).mockReturnValue([bigGroup]);
    (runSync as jest.Mock).mockResolvedValue({ status: "ok" });
    (restoreDeletionGroup as jest.Mock).mockResolvedValue({ restored: 1579, skipped: 0 });
  });

  afterEach(() => jest.useRealTimers());

  test("labels a group with its counts, sample titles and days until it is purged", async () => {
    mockContext();
    render(<RecentlyDeleted />);

    const group = await screen.findByTestId("recently-deleted-group");
    expect(group).toHaveTextContent("819 videos, 760 tag links");
    expect(group).toHaveTextContent("Frieren Ep 12");
    expect(group).toHaveTextContent("Dandadan Ep 3");
    expect(group).toHaveTextContent("+817 more");
    expect(group).toHaveTextContent("Permanently deleted in 30 days");
  });

  test("shows an empty state when nothing has been deleted", async () => {
    mockContext();
    (groupTombstones as jest.Mock).mockReturnValue([]);
    render(<RecentlyDeleted />);

    expect(await screen.findByTestId("recently-deleted-empty")).toHaveTextContent("Nothing deleted in the last 30 days.");
  });

  test("disables restore and explains why while Kita Sync is paused", async () => {
    mockContext({ isKitaSyncPaused: true });
    render(<RecentlyDeleted />);

    expect(await screen.findByTestId("recently-deleted-restore")).toBeDisabled();
    expect(screen.getByText("Resume Kita Sync to restore.")).toBeInTheDocument();
  });

  test("restore syncs first, restores the re-fetched group, syncs again, then reports the result", async () => {
    const syncNow = mockContext();
    render(<RecentlyDeleted />);

    fireEvent.click(await screen.findByTestId("recently-deleted-restore"));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Restored 1579 items", status: "success" }))
    );
    expect(fetchTombstones).toHaveBeenCalledTimes(3); // mount, re-fetch after pre-sync, refresh after restore
    expect(restoreDeletionGroup).toHaveBeenCalledWith(bigGroup, bigGroup.tombstones);
    const order = [
      (runSync as jest.Mock).mock.invocationCallOrder[0],
      (restoreDeletionGroup as jest.Mock).mock.invocationCallOrder[0],
      syncNow.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("mentions skipped items in the success toast", async () => {
    mockContext();
    (restoreDeletionGroup as jest.Mock).mockResolvedValue({ restored: 10, skipped: 3 });
    render(<RecentlyDeleted />);

    fireEvent.click(await screen.findByTestId("recently-deleted-restore"));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Restored 10 items", description: "3 skipped (already exist)" })
      )
    );
  });

  test("does not restore when the pre-sync fails", async () => {
    const syncNow = mockContext();
    (runSync as jest.Mock).mockResolvedValue({ status: "error", message: "offline" });
    render(<RecentlyDeleted />);

    fireEvent.click(await screen.findByTestId("recently-deleted-restore"));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Restore failed", status: "error" })));
    expect(restoreDeletionGroup).not.toHaveBeenCalled();
    expect(syncNow).not.toHaveBeenCalled();
  });

  test("does not sync again when the restore itself fails", async () => {
    const syncNow = mockContext();
    (restoreDeletionGroup as jest.Mock).mockResolvedValue({ restored: 0, skipped: 0, error: "quota exceeded" });
    render(<RecentlyDeleted />);

    fireEvent.click(await screen.findByTestId("recently-deleted-restore"));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Restore failed", status: "error", description: "quota exceeded" })
      )
    );
    expect(syncNow).not.toHaveBeenCalled();
  });
});

describe("RecentlyDeleted — partially purged group", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => jest.useRealTimers());

  test("still restores what's left when the group's oldest rows were purged by the pre-sync", async () => {
    mockContext();
    const oldest = { table: "videos" as const, row: { id: "purged", updated_at: NOW - 10, deleted_at: NOW - 10 } };
    const newest = { table: "videos" as const, row: { id: "kept", updated_at: NOW, deleted_at: NOW } };
    const listed: DeletionGroup = { ...bigGroup, tombstones: [oldest, newest] };
    const survivor: DeletionGroup = { ...bigGroup, tombstones: [newest] };
    (fetchTombstones as jest.Mock).mockResolvedValue({ tombstones: [newest] });
    (groupTombstones as jest.Mock).mockReturnValueOnce([listed]).mockReturnValue([survivor]);
    (runSync as jest.Mock).mockResolvedValue({ status: "ok" });
    (restoreDeletionGroup as jest.Mock).mockResolvedValue({ restored: 1, skipped: 0 });
    render(<RecentlyDeleted />);

    fireEvent.click(await screen.findByTestId("recently-deleted-restore"));

    await waitFor(() => expect(restoreDeletionGroup).toHaveBeenCalledWith(survivor, [newest]));
  });
});
