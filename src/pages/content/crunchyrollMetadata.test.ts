import { parseCrunchyrollEpisodeMetadata } from "./crunchyrollMetadata";

const dbzEpisode = {
  "@context": ["https://schema.org", {}],
  "@type": "TVEpisode",
  datePublished: "1989-05-03T00:00:00.000Z",
  episodeNumber: 2,
  name: "Part 1 | E2 - Reunions",
  partOfSeason: { "@type": "TVSeason", name: "Part 1", seasonNumber: 1 },
  partOfSeries: { "@type": "TVSeries", name: "Dragon Ball Z" },
};

describe("parseCrunchyrollEpisodeMetadata", () => {
  test("parses series title, episode, season number and year", () => {
    expect(parseCrunchyrollEpisodeMetadata([JSON.stringify(dbzEpisode)])).toEqual({
      seriesTitle: "Dragon Ball Z",
      episodeNumber: 2,
      seasonNumber: 1,
      seasonYear: 1989,
    });
  });

  test("parses a string episodeNumber", () => {
    const result = parseCrunchyrollEpisodeMetadata([JSON.stringify({ ...dbzEpisode, episodeNumber: "7" })]);
    expect(result.episodeNumber).toBe(7);
  });

  test("leaves seasonNumber undefined when partOfSeason is missing", () => {
    const withoutSeason = { ...dbzEpisode, partOfSeason: undefined };
    const result = parseCrunchyrollEpisodeMetadata([JSON.stringify(withoutSeason)]);
    expect(result.seasonNumber).toBeUndefined();
    expect(result.episodeNumber).toBe(2);
  });

  test("ignores non-TVEpisode blocks and malformed JSON", () => {
    const result = parseCrunchyrollEpisodeMetadata(["not json", JSON.stringify({ "@type": "Organization" }), JSON.stringify(dbzEpisode)]);
    expect(result).toEqual({ seriesTitle: "Dragon Ball Z", episodeNumber: 2, seasonNumber: 1, seasonYear: 1989 });
  });

  test("returns all-undefined when no TVEpisode exists", () => {
    expect(parseCrunchyrollEpisodeMetadata([JSON.stringify({ "@type": "Organization" })])).toEqual({
      seriesTitle: undefined,
      episodeNumber: undefined,
      seasonNumber: undefined,
      seasonYear: undefined,
    });
  });
});
