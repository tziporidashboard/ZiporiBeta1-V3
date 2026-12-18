import { CANONICAL_CATEGORIES, type CanonicalCategory, type TaxonDetails } from "./taxonomy-engine";

type BilingualLabel = { he: string; en: string };
export type SnapshotFilterGroup = "plants" | "arthropods";
export type ObservationSnapshotFields = {
  taxonomy: TaxonDetails;
  category: BilingualLabel;
  group: BilingualLabel;
  subgroup: BilingualLabel;
  filterGroup?: SnapshotFilterGroup;
};

const CATEGORY_ENGLISH: Record<CanonicalCategory, string> = {
  יונקים: "Mammals",
  עופות: "Birds",
  פרפרים: "Butterflies",
  שפיראים: "Dragonflies",
  "פרוקי רגליים": "Arthropods",
  צמחים: "Plants",
  "שאר המינים": "Other Species",
};

export function readSnapshotFields(
  row: Record<string, string>,
  filterGroup?: SnapshotFilterGroup,
): ObservationSnapshotFields {
  const category = row.taxa_category_he as CanonicalCategory;
  const flags = [row.is_invasive, row.is_rare, row.is_generic];
  if (
    !row.scientific_name?.trim() ||
    !CANONICAL_CATEGORIES.includes(category) ||
    CATEGORY_ENGLISH[category] !== row.taxa_category_en ||
    flags.some((flag) => flag !== "0" && flag !== "1") ||
    (row.is_invasive === "1" && row.is_rare === "1") ||
    ![row.user_category, row.user_category_he, row.user_subcategory, row.user_subcategory_he].every(
      (label) => label?.trim(),
    ) ||
    (filterGroup !== undefined && category !== "שאר המינים")
  ) {
    throw new Error("Invalid source classifications in unified observation CSV");
  }
  return {
    taxonomy: {
      name: row.hebrew_name || row.scientific_name,
      englishName: row.english_name,
      category,
      status: row.is_invasive === "1" ? "invasive" : row.is_rare === "1" ? "rare" : "other",
      isGeneric: row.is_generic === "1",
    },
    category: { he: row.taxa_category_he, en: row.taxa_category_en },
    group: { he: row.user_category_he, en: row.user_category },
    subgroup: { he: row.user_subcategory_he, en: row.user_subcategory },
    filterGroup,
  };
}
