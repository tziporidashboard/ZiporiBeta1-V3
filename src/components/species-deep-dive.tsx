/**
 * SpeciesDeepDive — "Species Deep Dive" analytics view, allowing users
 * to drill into a single taxa category and/or one or more specific
 * species (by scientific name) across the map, insights table, and
 * time-series chart.
 *
 * What it does:
 *   - Reads/writes deep-dive-specific state (`deepDive`/`deepDiveActions`)
 *     from `useObservations()`, separate from the main dashboard filters:
 *     `category` (active taxa tab), `species` (selected scientific
 *     names), `search` (species search box text).
 *   - Builds `groupedSpecies`: every distinct, non-generic species from
 *     `@/lib/species-map` bucketed into dashboard `TaxaGroupKey`
 *     categories via a Hebrew category-name mapping, plus reviewed
 *     observation-level groups for the verified additions.
 *   - Applies the shared dashboard filters (`globallyFilteredObservations`)
 *     then narrows further by the active deep-dive `category`/`species`
 *     selection (`deepDiveFiltered`) for the KPI summary and map.
 *   - Computes per-category and per-species observation counts to badge
 *     the category tabs and the species dropdown checkboxes.
 *   - Renders KPI strip, category tabs, the species picker, the
 *     `ObservationMap` (showing only the filtered observations),
 *     `SpeciesInsightsTable`, and `DeepDiveTimeSeriesChart`.
 *
 * Key helpers:
 *   - `parseObsTimestamp` / `areaMatches` — same filter-pipeline helpers
 *     as `@/components/dashboard.tsx`.
 *   - `getSpeciesGroup` — maps a scientific name + iconic taxon to a
 *     `TaxaGroupKey` via the shared `getTaxaGroup` classifier.
 *
 * Depends on: `@/lib/observations-store`, `@/lib/species-map`,
 *   `@/lib/taxonomy-engine`, `@/lib/survey-polygons`,
 *   `@/lib/monitoring-areas`, `@/lib/i18n`, `ObservationMap`,
 *   `SpeciesInsightsTable`, `DeepDiveTimeSeriesChart`,
 *   `SpeciesPicker`.
 * Called by: the "Species Deep Dive" route/tab in the app shell.
 */
import { matchesQualitySelection } from "@/lib/quality-filter";
import { useMemo } from "react";
import {
  useObservations,
  getSpeciesClassification,
  getTaxaGroup,
  getObservationTaxonDetails,
  getProfessionalTaxonomy,
  getObservationSpeciesKey,
  matchesSpeciesSelection,
  TAXA_GROUP_KEYS,
  type TaxaGroupKey,
} from "@/lib/observations-store";
import { useI18n } from "@/lib/i18n";
import { speciesMap, type SpeciesInfo } from "@/lib/species-map";
import { getObservationTaxonomyOverride } from "@/lib/observation-taxonomy-overrides";
import { SpeciesPicker } from "@/components/species-picker";
import { getSpeciesOptions } from "@/lib/species-search";
import { ObservationMap } from "@/components/observation-map";
import { getTopSpecies, SpeciesInsightsTable } from "@/components/species-insights-table";
import { DeepDiveTimeSeriesChart } from "@/components/deep-dive-time-series-chart";
import { getObservationArea, type SurveyAreaKey } from "@/lib/survey-polygons";
import { observationMatchesSelectedAreas } from "@/lib/monitoring-areas";

function parseObsTimestamp(dateStr: string): number {
  if (!dateStr || dateStr.length < 10) return NaN;
  const parts = dateStr.split("/");
  if (parts.length !== 3) return NaN;
  const day = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const year = parseInt(parts[2], 10);
  if (isNaN(day) || isNaN(month) || isNaN(year)) return NaN;
  return new Date(year, month, day).getTime();
}

function areaMatches(selectedAreas: Set<SurveyAreaKey>, area: SurveyAreaKey | null): boolean {
  if (selectedAreas.size === 0) return true;
  if (area === null) return selectedAreas.has("other_areas");
  return selectedAreas.has(area);
}

const CATEGORY_COLORS: Record<TaxaGroupKey, { active: string; inactive: string }> = {
  mammals: {
    active: "bg-purple-300 text-purple-900 border-purple-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  birds: {
    active: "bg-sky-300 text-sky-900 border-sky-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  butterflies: {
    active: "bg-orange-300 text-orange-900 border-orange-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  dragonflies: {
    active: "bg-teal-300 text-teal-900 border-teal-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  arthropods: {
    active: "bg-red-300 text-red-900 border-red-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  plants: {
    active: "bg-lime-300 text-lime-900 border-lime-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
  other: {
    active: "bg-gray-300 text-gray-900 border-gray-500 border-2 font-semibold",
    inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
  },
};

const DEFAULT_COLOR = {
  active: "bg-slate-300 text-slate-900 border-slate-500 border-2 font-semibold",
  inactive: "bg-gray-50 text-gray-500 border-gray-300 font-normal hover:bg-gray-100",
};

// Hex colors for chart lines per category
const CATEGORY_HEX: Record<TaxaGroupKey, string> = {
  mammals: "#a855f7",
  birds: "#0ea5e9",
  butterflies: "#f97316",
  dragonflies: "#14b8a6",
  arthropods: "#dc2626",
  plants: "#65a30d",
  other: "#6b7280",
};

const categories = TAXA_GROUP_KEYS;

/** Map a scientific name to the same high-level group used by the Dashboard. */
function getSpeciesGroup(scientific_name: string, iconicTaxon: string): TaxaGroupKey {
  return getTaxaGroup({
    observed_on: "",
    latitude: 0,
    longitude: 0,
    user_login: "",
    quality_grade: "",
    iconic_taxon_name: iconicTaxon,
    scientific_name,
    taxon_order_name: "",
    user_category: "",
    user_subcategory: "",
  });
}

type SpeciesChip = SpeciesInfo & { parentCategory: TaxaGroupKey };

export function SpeciesDeepDive() {
  const { t } = useI18n();
  const { observations, filters, deepDive, deepDiveActions, observationMonitoringAreaIndex, resetVersion } =
    useObservations();
  const { category, species, search } = deepDive;
  const activeCategory = category as TaxaGroupKey | null;
  const { setDeepDiveCategory, toggleDeepDiveSpecies, clearDeepDiveSpecies, setDeepDiveSearch } =
    deepDiveActions;

  // Group every identified (non-generic) species entry into dashboard categories
  const groupedSpecies = useMemo(() => {
    const grouped: Record<TaxaGroupKey, SpeciesChip[]> = {
      mammals: [],
      birds: [],
      butterflies: [],
      dragonflies: [],
      arthropods: [],
      plants: [],
      other: [],
    };

    if (observations.some((observation) => observation.snapshotFields)) {
      const keys = new Set<string>();
      for (const observation of observations) {
        const details = getObservationTaxonDetails(observation);
        if (details.isGeneric) continue;
        const group = getTaxaGroup(observation);
        const name = getObservationSpeciesKey(observation);
        const key = JSON.stringify([group, name]);
        if (keys.has(key)) continue;
        keys.add(key);
        grouped[group].push({
          Scientific_Name: name,
          Hebrew_Name: details.name,
          English_Name: details.englishName,
          Category: details.category,
          parentCategory: group,
        });
      }
      for (const group of categories) {
        grouped[group].sort((a, b) => a.Scientific_Name.localeCompare(b.Scientific_Name));
      }
      return grouped;
    }

    // Map canonical categories to Dashboard TaxaGroupKeys
    const categoryMapping: Record<string, TaxaGroupKey> = {
      יונקים: "mammals",
      עופות: "birds",
      פרפרים: "butterflies",
      שפיראים: "dragonflies",
      "פרוקי רגליים": "arthropods",
      צמחים: "plants",
      "שאר המינים": "other",
    };

    const uniqueSpecies = new Map(speciesMap.map((entry) => [entry.Scientific_Name, entry]));
    for (const entry of uniqueSpecies.values()) {
      if (entry.isGeneric) continue;
      const group = categoryMapping[entry.Category] || "other";
      grouped[group].push({ ...entry, parentCategory: group });
    }

    // A name may occur in different groups in historical and corrected records.
    // Keep the existing catalog and add the reviewed observation-level groups.
    for (const observation of observations) {
      const professional = getProfessionalTaxonomy(observation);
      if (professional && !professional.isGeneric) {
        const group = getTaxaGroup(observation);
        const entry = {
          Scientific_Name: getObservationSpeciesKey(observation),
          Hebrew_Name: professional.name,
          English_Name: professional.englishName,
          Category: professional.category,
          parentCategory: group,
        };
        // Add a scoped choice; never move a historical/iNaturalist catalog entry.
        if (!grouped[group].some((item) => item.Scientific_Name === entry.Scientific_Name)) {
          grouped[group].push(entry);
        }
        continue;
      }
      if (getObservationTaxonomyOverride(observation) === null) continue;
      const entry = uniqueSpecies.get(observation.scientific_name);
      if (!entry || entry.isGeneric) continue;
      const group = getTaxaGroup(observation);
      if (!grouped[group].some((item) => item.Scientific_Name === entry.Scientific_Name)) {
        grouped[group].push({ ...entry, parentCategory: group });
      }
    }

    for (const group of categories) {
      grouped[group].sort((a, b) => a.Scientific_Name.localeCompare(b.Scientific_Name));
    }
    return grouped;
  }, [observations]);

  const speciesOptions = useMemo(
    () => getSpeciesOptions(groupedSpecies, activeCategory),
    [groupedSpecies, activeCategory],
  );

  const globallyFilteredObservations = useMemo(() => {
    return observations.filter((o) => {
      if (filters.dateRange) {
        const ts = parseObsTimestamp(o.observed_on);
        if (isNaN(ts) || ts < filters.dateRange.start || ts > filters.dateRange.end) return false;
      }
      if (!matchesQualitySelection(o, filters.qualityGrades)) return false;
      if (filters.time.size > 0) {
        if (!o.observed_on || o.observed_on.length < 10) return false;
        const parts = o.observed_on.split("/");
        if (parts.length !== 3) return false;
        const entry = filters.time.get(parts[2]);
        if (!entry || (entry.size > 0 && !entry.has(parts[1]))) return false;
      }
      if (filters.taxa.size > 0 && !filters.taxa.has(getTaxaGroup(o))) return false;
      if (!o.user_category || !filters.groups.has(o.user_category)) {
        return false;
      }

      if (
        o.user_category === "local_communities" &&
        !filters.localCommunitySubgroups.has(o.user_subcategory)
      ) {
        return false;
      }
      if (
        !observationMatchesSelectedAreas(
          o,
          filters.areas,
          filters.monitoringAreas,
          observationMonitoringAreaIndex,
          filters.drawnPolygon,
        )
      )
        return false;
      if (filters.speciesTypes.size > 0 && !filters.speciesTypes.has(getSpeciesClassification(o)))
        return false;
      return true;
    });
  }, [observations, filters, observationMonitoringAreaIndex]);

  // Data pipeline: filter observations by deep dive selections
  const deepDiveFiltered = useMemo(() => {
    return globallyFilteredObservations.filter((o) => {
      if (category && getTaxaGroup(o) !== category) return false;
      if (!matchesSpeciesSelection(o, species)) return false;
      return true;
    });
  }, [globallyFilteredObservations, category, species]);

  // Summary stats
  const summary = useMemo(() => {
    const observers = new Set<string>();
    const speciesSet = new Set<string>();
    let unidentified = 0;
    for (const o of deepDiveFiltered) {
      if (o.user_login) observers.add(o.user_login);
      const details = getObservationTaxonDetails(o);
      if (details.isGeneric) {
        unidentified++;
      } else if (o.scientific_name) {
        speciesSet.add(getObservationSpeciesKey(o));
      }
    }
    return {
      rows: deepDiveFiltered.length,
      observers: observers.size,
      species: speciesSet.size,
      unidentified,
    };
  }, [deepDiveFiltered]);

  const categoryObservationCounts = useMemo(() => {
    const counts: Record<TaxaGroupKey, number> = {
      mammals: 0,
      birds: 0,
      butterflies: 0,
      dragonflies: 0,
      arthropods: 0,
      plants: 0,
      other: 0,
    };
    for (const o of globallyFilteredObservations) {
      const group = getTaxaGroup(o);
      counts[group] += 1;
    }
    return counts;
  }, [globallyFilteredObservations]);

  const speciesObservationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of globallyFilteredObservations) {
      if ((activeCategory && getTaxaGroup(o) !== activeCategory) || !o.scientific_name) continue;
      const key = getObservationSpeciesKey(o);
      if (!matchesSpeciesSelection(o, new Set([key]))) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [globallyFilteredObservations, activeCategory]);

  const tableSpecies = useMemo(
    () =>
      new Set(
        getTopSpecies(globallyFilteredObservations, species, activeCategory).map(
          (entry) => entry.scientificName,
        ),
      ),
    [globallyFilteredObservations, species, activeCategory],
  );
  const activeColors = activeCategory
    ? CATEGORY_COLORS[activeCategory] || DEFAULT_COLOR
    : DEFAULT_COLOR;

  return (
    <main className="flex h-full w-full flex-col overflow-hidden">
      {/* Top Row: KPIs on side + Category tabs centered */}
      <div className="flex min-h-14 w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-1 sm:flex-nowrap">
        <div className="flex items-center gap-3 shrink-0">
          <div className="flex flex-col items-center">
            <span className="text-lg font-semibold tabular-nums leading-none">
              {summary.rows.toLocaleString()}
            </span>
            <span className="text-[10px] text-muted-foreground leading-tight">
              {t("totalRows")}
            </span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-lg font-semibold tabular-nums leading-none">
              {summary.observers.toLocaleString()}
            </span>
            <span className="text-[10px] text-muted-foreground leading-tight">
              {t("uniqueObservers")}
            </span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-lg font-semibold tabular-nums leading-none">
              {summary.species.toLocaleString()}
            </span>
            <span className="text-[10px] text-muted-foreground leading-tight">
              {t("uniqueSpecies")}
            </span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-lg font-semibold tabular-nums leading-none">
              {summary.unidentified.toLocaleString()}
            </span>
            <span className="text-[10px] text-muted-foreground leading-tight">
              {t("unidentified")}
            </span>
          </div>
        </div>
        <div className="flex flex-1 flex-wrap items-center justify-center gap-2">
          {categories.map((cat) => {
            const colors = CATEGORY_COLORS[cat] || DEFAULT_COLOR;
            const isActive = category === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={isActive}
                onClick={() => setDeepDiveCategory(category === cat ? null : cat)}
                className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm font-medium transition-all duration-200 ${
                  isActive ? colors.active : colors.inactive
                }`}
              >
                {t(`tg_${cat}`)}
                <span className="opacity-60 text-[10px]">
                  ({categoryObservationCounts[cat].toLocaleString()})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <SpeciesPicker
        key={resetVersion + ":" + (activeCategory ?? "")}
        options={speciesOptions}
        counts={speciesObservationCounts}
        selected={species}
        query={search}
        onQueryChange={setDeepDiveSearch}
        onToggle={toggleDeepDiveSpecies}
        onClear={clearDeepDiveSpecies}
      />

      {/* Map Container */}
      <div className="relative isolate z-0 h-[50%] shrink-0 px-2 pt-1">
        <div className="h-full w-full rounded-lg shadow-sm overflow-hidden">
          <ObservationMap data={deepDiveFiltered} selectedSpecies={species} />
        </div>
      </div>

      {/* Bottom Section (Table & Chart) */}
      <div className="flex-1 min-h-0 px-2 pt-2 pb-1 grid grid-cols-1 lg:grid-cols-2 gap-2">
        <SpeciesInsightsTable
          data={globallyFilteredObservations}
          prioritySpecies={species}
          priorityCategory={activeCategory}
        />
        <DeepDiveTimeSeriesChart
          allObservations={globallyFilteredObservations}
          category={activeCategory}
          selectedSpecies={tableSpecies}
          categoryColor={activeCategory ? CATEGORY_HEX[activeCategory] : "#64748b"}
        />
      </div>
    </main>
  );
}
