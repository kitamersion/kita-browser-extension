const STYLE_ID = "kita-next-episode-spoiler-guard";
const CARD_SELECTOR = '[data-t="next-episode"]';
const CLEANED_ATTR = "data-kita-spoiler-safe";
const GUARDED_ATTRS = ["aria-label", "alt"] as const;
const HIDDEN_TITLE_TEXT = "Title hidden";

// Keeps everything up to and including the episode number and drops the spoilery rest:
// "Part 1 | E3 - The Saiyan Arrives" -> "Part 1 | E3", "Play Episode 4 - Piccolo's Plan" -> "Play Episode 4".
// Returns "" when there's no episode number to keep, so nothing of the title survives.
export const spoilerSafeEpisodeLabel = (label: string): string => {
  const match = label.match(/^(.*?\b(?:E|Episode\s+)\d+(?:\.\d+)?)/);
  return match ? match[1].trim() : "";
};

// Crunchyroll's thumbnail wrapper is the only stable hook (data-t); class names are build-hashed.
// The card stays invisible until it has been cleaned so a freshly rendered title never flashes up.
const GUARD_CSS = `
${CARD_SELECTOR} figure { overflow: hidden; }
${CARD_SELECTOR} img { filter: blur(16px); transform: scale(1.15); }
${CARD_SELECTOR}:not([${CLEANED_ATTR}]) { visibility: hidden; }
`;

export type NextEpisodeSpoilerGuard = { enable: () => void; disable: () => void };

// Blurs the "Next Episode" thumbnail and trims its title (and the alt/aria-label copies of it) down
// to the episode number. Text is rewritten in place - never replaced - so when Crunchyroll's React
// later updates the same nodes on episode navigation, the observer sees it and re-cleans, and
// disable() can put the latest original back.
export const createNextEpisodeSpoilerGuard = (doc: Document): NextEpisodeSpoilerGuard => {
  const originalText = new Map<Text, string>();
  const safeText = new Map<Text, string>();
  const originalAttrs = new Map<Element, Map<string, string>>();
  const safeAttrs = new Map<Element, Map<string, string>>();
  let observer: MutationObserver | undefined;

  const guardText = (node: Text) => {
    const current = node.nodeValue ?? "";
    if (safeText.get(node) === current) return;
    const safe = spoilerSafeEpisodeLabel(current) || HIDDEN_TITLE_TEXT;
    originalText.set(node, current);
    safeText.set(node, safe);
    if (current !== safe) node.nodeValue = safe;
  };

  const guardAttr = (element: Element, attr: string, toSafe: (value: string) => string) => {
    const current = element.getAttribute(attr);
    if (!current) return;
    if (safeAttrs.get(element)?.get(attr) === current) return;
    const safe = toSafe(current);
    const originals = originalAttrs.get(element) ?? new Map<string, string>();
    const safes = safeAttrs.get(element) ?? new Map<string, string>();
    originals.set(attr, current);
    safes.set(attr, safe);
    originalAttrs.set(element, originals);
    safeAttrs.set(element, safes);
    if (current !== safe) element.setAttribute(attr, safe);
  };

  const cleanCard = (card: Element) => {
    card.querySelectorAll("h3").forEach((heading) => {
      const walker = doc.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.nodeValue ?? "").trim()) guardText(node as Text);
      }
    });
    card.querySelectorAll("[aria-label]").forEach((element) => guardAttr(element, "aria-label", spoilerSafeEpisodeLabel));
    card.querySelectorAll("img[alt]").forEach((element) => guardAttr(element, "alt", () => ""));
    if (!card.hasAttribute(CLEANED_ATTR)) card.setAttribute(CLEANED_ATTR, "");
  };

  const cleanAll = () => doc.querySelectorAll(CARD_SELECTOR).forEach(cleanCard);

  const enable = () => {
    if (observer) return;
    if (!doc.getElementById(STYLE_ID)) {
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = GUARD_CSS;
      (doc.head ?? doc.documentElement).appendChild(style);
    }
    cleanAll();
    observer = new MutationObserver(cleanAll);
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...GUARDED_ATTRS],
    });
  };

  const disable = () => {
    observer?.disconnect();
    observer = undefined;

    originalText.forEach((original, node) => {
      if (node.nodeValue === safeText.get(node)) node.nodeValue = original;
    });
    originalAttrs.forEach((attrs, element) => {
      attrs.forEach((original, attr) => {
        if (element.getAttribute(attr) === safeAttrs.get(element)?.get(attr)) element.setAttribute(attr, original);
      });
    });
    originalText.clear();
    safeText.clear();
    originalAttrs.clear();
    safeAttrs.clear();

    doc.getElementById(STYLE_ID)?.remove();
    doc.querySelectorAll(`[${CLEANED_ATTR}]`).forEach((card) => card.removeAttribute(CLEANED_ATTR));
  };

  return { enable, disable };
};
