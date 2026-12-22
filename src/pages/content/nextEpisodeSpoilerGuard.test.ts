import { createNextEpisodeSpoilerGuard, spoilerSafeEpisodeLabel } from "./nextEpisodeSpoilerGuard";

// Trimmed from Crunchyroll's real "Next Episode" card (generated class names kept as-is).
const NEXT_EPISODE_HTML = `
<div class="erc-prev-next-episode episode" data-t="next-episode">
  <a aria-label="" class="title" href="/watch/GPWUKED3G/piccolos-plan"><span>Next Episode</span></a>
  <div class="playable-card-mini-static--WU--V" data-t="playable-card-mini">
    <a aria-label="Play Episode 4 - Piccolo's Plan" class="playable-card-mini-static__link--UOJQm" href="/watch/GPWUKED3G/piccolos-plan"></a>
    <a aria-label="" href="/watch/GPWUKED3G/piccolos-plan" class="playable-card-mini-static__thumbnail-wrapper--kGEEH">
      <picture><img alt="" data-t="card-image" src="https://example.com/blur.png"></picture>
      <picture><img alt="Piccolo's Plan" data-t="card-image" src="https://example.com/full.png"></picture>
    </a>
    <h3 class="playable-card-mini-static__title--fp9y6">
      <a aria-label="" href="/watch/GPWUKED3G/piccolos-plan" class="playable-card-mini-static__title-link--NcI2h">E4 - Piccolo's Plan</a>
    </h3>
    <div class="meta-tags__tag-wrapper--fzf-1" aria-label="E4 - Piccolo's Plan. Available in American English dub and with American English subtitles."></div>
  </div>
</div>`;

const flushMutations = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("spoilerSafeEpisodeLabel", () => {
  test.each([
    ["E4 - Piccolo's Plan", "E4"],
    ["Part 1 | E3 - The Saiyan Arrives", "Part 1 | E3"],
    ["Play Episode 4 - Piccolo's Plan", "Play Episode 4"],
    ["E4 - Piccolo's Plan. Available in American English dub and with American English subtitles.", "E4"],
    ["E12.5 - Recap Special", "E12.5"],
  ])("%s -> %s", (input, expected) => {
    expect(spoilerSafeEpisodeLabel(input)).toBe(expected);
  });

  test("hides the whole label when there is no episode number to keep", () => {
    expect(spoilerSafeEpisodeLabel("Piccolo's Plan")).toBe("");
  });
});

describe("createNextEpisodeSpoilerGuard", () => {
  let guard: ReturnType<typeof createNextEpisodeSpoilerGuard>;

  beforeEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = NEXT_EPISODE_HTML;
    guard = createNextEpisodeSpoilerGuard(document);
  });

  afterEach(() => guard.disable());

  const card = () => document.querySelector('[data-t="next-episode"]') as HTMLElement;
  const titleLink = () => card().querySelector("h3 a") as HTMLElement;

  test("shortens the title to the episode number and strips spoiler text from alt and aria-labels", () => {
    guard.enable();

    expect(titleLink().textContent).toBe("E4");
    expect(card().querySelector('[aria-label^="Play"]')?.getAttribute("aria-label")).toBe("Play Episode 4");
    expect(card().querySelector(".meta-tags__tag-wrapper--fzf-1")?.getAttribute("aria-label")).toBe("E4");
    expect(Array.from(card().querySelectorAll("img")).map((img) => img.getAttribute("alt"))).toEqual(["", ""]);
    expect(card().textContent).not.toContain("Piccolo");
  });

  test("injects a style that blurs the next-episode thumbnail", () => {
    guard.enable();

    const style = document.getElementById("kita-next-episode-spoiler-guard");
    expect(style?.textContent).toContain('[data-t="next-episode"] img');
    expect(style?.textContent).toContain("blur(");
  });

  test("cleans a card Crunchyroll renders after the guard is enabled", async () => {
    document.body.innerHTML = "";
    guard.enable();

    document.body.innerHTML = NEXT_EPISODE_HTML;
    await flushMutations();

    expect(titleLink().textContent).toBe("E4");
  });

  test("re-cleans when Crunchyroll rewrites the title in place (episode navigation)", async () => {
    guard.enable();

    titleLink().textContent = "E5 - Goku's Ordeal";
    await flushMutations();

    expect(titleLink().textContent).toBe("E5");
  });

  test("disable restores the original text and removes the blur style", () => {
    guard.enable();
    guard.disable();

    expect(titleLink().textContent).toBe("E4 - Piccolo's Plan");
    expect(card().querySelector('[aria-label^="Play"]')?.getAttribute("aria-label")).toBe("Play Episode 4 - Piccolo's Plan");
    expect(card().querySelectorAll("img")[1].getAttribute("alt")).toBe("Piccolo's Plan");
    expect(document.getElementById("kita-next-episode-spoiler-guard")).toBeNull();
  });

  test("leaves pages without a next-episode card untouched", () => {
    document.body.innerHTML = `<h3><a>E9 - Unrelated Title</a></h3>`;
    guard.enable();

    expect(document.body.textContent).toContain("E9 - Unrelated Title");
  });
});
