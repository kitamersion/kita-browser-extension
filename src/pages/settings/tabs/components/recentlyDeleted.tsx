import React, { useCallback, useEffect, useState } from "react";
import { Alert, AlertIcon, Box, Button, Flex, HStack, Spinner, Text, VStack } from "@chakra-ui/react";
import { RepeatIcon } from "@chakra-ui/icons";
import {
  DeletionGroup,
  Tombstone,
  TombstoneTable,
  TOMBSTONE_RETENTION_DAYS,
  fetchTombstones,
  groupTombstones,
  restoreDeletionGroup,
} from "@/api/sync/recentlyDeleted";
import { runSync } from "@/api/sync/syncEngine";
import { useSyncContext } from "@/context/syncContext";
import { useToastContext } from "@/context/toastNotificationContext";

const DAY_MS = 24 * 60 * 60 * 1000;

const COUNT_LABELS: Record<TombstoneTable, [string, string]> = {
  videos: ["video", "videos"],
  tags: ["tag", "tags"],
  auto_tags: ["auto-tag rule", "auto-tag rules"],
  video_tags: ["tag link", "tag links"],
};

const describeCounts = (counts: DeletionGroup["counts"]) =>
  (Object.keys(COUNT_LABELS) as TombstoneTable[])
    .filter((table) => counts[table] > 0)
    .map((table) => `${counts[table]} ${COUNT_LABELS[table][counts[table] === 1 ? 0 : 1]}`)
    .join(", ");

const daysUntilPurge = (deletedAt: number) => Math.max(0, TOMBSTONE_RETENTION_DAYS - Math.floor((Date.now() - deletedAt) / DAY_MS));

const PRE_SYNC_FAILURE_REASONS: Record<string, string> = {
  paused: "Kita Sync is paused. Resume it to restore.",
  "quota-exceeded": "Storage quota exceeded. Free up space to restore.",
  "no-session": "You're signed out. Sign in to restore.",
};

const RecentlyDeleted: React.FC = () => {
  const { syncNow, isSyncing, isKitaSyncPaused } = useSyncContext();
  const { showToast } = useToastContext();
  const [groups, setGroups] = useState<DeletionGroup[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [restoringGroupId, setRestoringGroupId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    const { tombstones, error } = await fetchTombstones();
    setIsLoading(false);
    setLoadError(error ?? null);
    setGroups(error ? null : groupTombstones(tombstones));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const restore = useCallback(
    async (group: DeletionGroup) => {
      setRestoringGroupId(group.id);
      try {
        // Push any deletion that hasn't synced yet, so it's on the server and part of this restore.
        const syncResult = await runSync();
        if (syncResult.status !== "ok") {
          const description = PRE_SYNC_FAILURE_REASONS[syncResult.status] ?? syncResult.message;
          showToast({ title: "Restore failed", status: "error", description });
          return;
        }

        // The pre-sync can add rows to this deletion, so restore what the server holds now. The group
        // is re-found by one of its rows rather than by id, since new rows can shift its start time. The
        // newest row is used: the pre-sync purges anything past retention, oldest first.
        const { tombstones, error: fetchError } = await fetchTombstones();
        if (fetchError) {
          showToast({ title: "Restore failed", status: "error", description: fetchError });
          return;
        }
        const anchorId = group.tombstones[group.tombstones.length - 1]?.row.id;
        const freshGroup = groupTombstones(tombstones).find((candidate) =>
          candidate.tombstones.some((tombstone: Tombstone) => tombstone.row.id === anchorId)
        );
        if (!freshGroup) {
          showToast({ title: "Already restored or permanently removed", status: "warning" });
          return;
        }

        const { restored, skipped, error: restoreError } = await restoreDeletionGroup(freshGroup, tombstones);
        if (restoreError) {
          showToast({ title: "Restore failed", status: "error", description: restoreError });
          return;
        }

        // Pulls the restored rows back down and refreshes every data context.
        await syncNow();
        showToast({
          title: `Restored ${restored} item${restored === 1 ? "" : "s"}`,
          status: "success",
          description: skipped > 0 ? `${skipped} skipped (already exist)` : undefined,
        });
      } finally {
        setRestoringGroupId(null);
        await load();
      }
    },
    [load, showToast, syncNow]
  );

  const isRestoreDisabled = isKitaSyncPaused || isSyncing || restoringGroupId !== null;

  return (
    <Box bg="bg.secondary" border="1px solid" borderColor="border.primary" rounded="2xl" p={6} data-testid="recently-deleted">
      <Flex justify="space-between" align="center" mb={2}>
        <Text fontSize="xs" color="text.secondary" fontWeight="medium" textTransform="uppercase" letterSpacing="wider">
          Recently deleted
        </Text>
        <Button
          data-testid="recently-deleted-refresh"
          size="sm"
          variant="kita-outline"
          leftIcon={<RepeatIcon />}
          isLoading={isLoading}
          onClick={() => load()}
        >
          Refresh
        </Button>
      </Flex>
      <Text mb={4} fontSize="sm" color="text.secondary">
        Deleted items are kept for {TOMBSTONE_RETENTION_DAYS} days, then removed for good.
      </Text>
      {isKitaSyncPaused && (
        <Text mb={3} fontSize="sm" color="text.tertiary">
          Resume Kita Sync to restore.
        </Text>
      )}

      {loadError && (
        <Alert status="error" variant="kita" rounded="lg" fontSize="sm">
          <AlertIcon />
          {loadError}
        </Alert>
      )}
      {!groups && !loadError && <Spinner size="sm" color="accent.primary" />}
      {groups && groups.length === 0 && (
        <Text data-testid="recently-deleted-empty" fontSize="sm" color="text.tertiary">
          Nothing deleted in the last {TOMBSTONE_RETENTION_DAYS} days.
        </Text>
      )}
      {groups && groups.length > 0 && (
        <VStack align="stretch" spacing={3}>
          {groups.map((group) => {
            const moreTitles = group.counts.videos - group.sampleTitles.length;
            const daysLeft = daysUntilPurge(group.deletedAt);
            return (
              <HStack
                key={group.id}
                data-testid="recently-deleted-group"
                justify="space-between"
                align="flex-start"
                borderTop="1px solid"
                borderColor="border.primary"
                pt={3}
              >
                <VStack align="flex-start" spacing={0.5}>
                  <Text fontSize="sm" color="text.primary">
                    {new Date(group.deletedAt).toLocaleString()} · {describeCounts(group.counts)}
                  </Text>
                  {group.sampleTitles.length > 0 && (
                    <Text fontSize="xs" color="text.secondary" noOfLines={1}>
                      {group.sampleTitles.join(", ")}
                      {moreTitles > 0 ? `, … +${moreTitles} more` : ""}
                    </Text>
                  )}
                  <Text fontSize="xs" color="text.tertiary">
                    Permanently deleted in {daysLeft} day{daysLeft === 1 ? "" : "s"}
                  </Text>
                </VStack>
                <Button
                  data-testid="recently-deleted-restore"
                  size="sm"
                  variant="kita"
                  isLoading={restoringGroupId === group.id}
                  isDisabled={isRestoreDisabled}
                  onClick={() => restore(group)}
                >
                  Restore
                </Button>
              </HStack>
            );
          })}
        </VStack>
      )}
    </Box>
  );
};

export default RecentlyDeleted;
