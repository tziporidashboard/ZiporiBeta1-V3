import type { Lang } from "./i18n";
import { getSpeciesSearchAlias } from "./observation-species-completions";
import { getSpeciesEnglishName, getSpeciesHebrewName, lookupSpecies } from "./species-dictionary";
import type { SpeciesInfo } from "./species-map";

const HEBREW_LETTER = /[א-ת]/;

function commonName(value: string | undefined): string {
  const name = value?.trim() ?? "";
  return name.toUpperCase() === "N/A" ? "" : name;
}

function getSpeciesLabel(species: SpeciesInfo, lang: Lang): string {
  const hebrew = commonName(species.Hebrew_Name);
  const name =
    lang === "he" ? (HEBREW_LETTER.test(hebrew) ? hebrew : "") : commonName(species.English_Name);
  return name || species.Scientific_Name;
}

export function getSpeciesOptions<Group extends string>(
  grouped: Record<Group, readonly SpeciesInfo[]>,
  activeCategory: Group | null,
): readonly SpeciesInfo[] {
  if (activeCategory) return grouped[activeCategory];
  const byName = new Map<string, SpeciesInfo>();
  for (const group of Object.values<readonly SpeciesInfo[]>(grouped)) {
    for (const species of group) byName.set(species.Scientific_Name, species);
  }
  return [...byName.values()];
}

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{Mark}/gu, "")
    .replace(/['"‘’‚‛“”„‟′″׳״]/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

export function indexSpeciesOptions(options: readonly SpeciesInfo[], lang: Lang) {
  const collator = new Intl.Collator(lang, { sensitivity: "base" });
  return options
    .map((species) => {
      const scientific = species.Scientific_Name;
      const alias = getSpeciesSearchAlias(scientific);
      const names = new Set([normalize(scientific)]);
      for (const identity of [scientific, alias].filter(Boolean)) {
        const dictionaryEntry = lookupSpecies(identity);
        for (const value of [
          identity,
          species.Hebrew_Name,
          species.English_Name,
          dictionaryEntry?.Hebrew_Name,
          dictionaryEntry?.English_Name,
          getSpeciesHebrewName(identity),
          getSpeciesEnglishName(identity),
        ]) {
          const normalized = normalize(commonName(value));
          if (normalized) names.add(normalized);
        }
      }
      return { species, label: getSpeciesLabel(species, lang), names: [...names] };
    })
    .sort(
      (first, second) =>
        collator.compare(first.label, second.label) ||
        collator.compare(first.species.Scientific_Name, second.species.Scientific_Name),
    );
}

type IndexedSpecies = ReturnType<typeof indexSpeciesOptions>;

export function filterSpeciesOptions(options: IndexedSpecies, query: string): IndexedSpecies {
  const normalized = normalize(query);
  if (!normalized) return options;
  const terms = normalized.split(" ");
  return options.filter(({ names }) =>
    names.some((name) => terms.every((term) => name.includes(term))),
  );
}
