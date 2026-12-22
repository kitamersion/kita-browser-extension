export type CrunchyrollEpisodeMetadata = {
  seriesTitle?: string;
  episodeNumber?: number;
  seasonNumber?: number;
  seasonYear?: number;
};

const toNumber = (value: unknown): number | undefined => {
  const parsed = typeof value === "number" ? value : parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

// Reads the schema.org TVEpisode block Crunchyroll embeds on watch pages. seasonNumber is what lets
// the AniList sync tell whether episodeNumber is safe to trust - Crunchyroll restarts numbering per
// season/part (e.g. Dragon Ball Z "Part 2, E1") while AniList keeps one linear count.
export const parseCrunchyrollEpisodeMetadata = (jsonLdTexts: string[]): CrunchyrollEpisodeMetadata => {
  for (const text of jsonLdTexts) {
    let metadata;
    try {
      metadata = JSON.parse(text);
    } catch {
      continue;
    }
    if (metadata?.["@type"] !== "TVEpisode") continue;

    const publishedYear = metadata.datePublished ? new Date(metadata.datePublished).getFullYear() : undefined;
    return {
      seriesTitle: metadata.partOfSeries?.name ?? undefined,
      episodeNumber: toNumber(metadata.episodeNumber),
      seasonNumber: toNumber(metadata.partOfSeason?.seasonNumber),
      seasonYear: toNumber(publishedYear),
    };
  }

  return { seriesTitle: undefined, episodeNumber: undefined, seasonNumber: undefined, seasonYear: undefined };
};
