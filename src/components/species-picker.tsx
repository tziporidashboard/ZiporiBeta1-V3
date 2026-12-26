import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { filterSpeciesOptions, indexSpeciesOptions } from "@/lib/species-search";
import type { SpeciesInfo } from "@/lib/species-map";
import { cn } from "@/lib/utils";

const VISIBLE_SELECTIONS = 2;

type Props = {
  options: readonly SpeciesInfo[];
  counts: ReadonlyMap<string, number>;
  selected: ReadonlySet<string>;
  query: string;
  onQueryChange: (query: string) => void;
  onToggle: (scientificName: string) => void;
  onClear: () => void;
};

export function SpeciesPicker({
  options,
  counts,
  selected,
  query,
  onQueryChange,
  onToggle,
  onClear,
}: Props) {
  const { t, lang } = useI18n();
  const formatCount = useMemo(() => new Intl.NumberFormat(lang), [lang]);
  const [panel, setPanel] = useState<"results" | "selected" | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const resultsId = useId();
  const selectionsId = useId();
  const resultsOpen = panel === "results";

  const indexed = useMemo(() => indexSpeciesOptions(options, lang), [options, lang]);
  const available = useMemo(
    () => indexed.filter(({ species }) => counts.has(species.Scientific_Name)),
    [indexed, counts],
  );
  const matches = useMemo(() => filterSpeciesOptions(available, query), [available, query]);
  const chosen = useMemo(
    () => indexed.filter(({ species }) => selected.has(species.Scientific_Name)),
    [indexed, selected],
  );
  const hiddenSelections = chosen.slice(VISIBLE_SELECTIONS);

  useEffect(() => {
    if (!panel) return;
    const closeOutside = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setPanel(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [panel]);

  useEffect(() => {
    if (!resultsRef.current) return;
    resultsRef.current.scrollTop = 0;
  }, [resultsOpen, query, lang]);

  useEffect(() => {
    if (!resultsOpen || !pendingFocus.current) return;
    const checkboxes = resultsRef.current?.querySelectorAll<HTMLInputElement>("input");
    checkboxes?.item(pendingFocus.current === "first" ? 0 : checkboxes.length - 1)?.focus();
    pendingFocus.current = null;
  }, [resultsOpen]);

  function handleSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && resultsOpen && matches.length === 1) {
      event.preventDefault();
      onToggle(matches[0].species.Scientific_Name);
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const first = event.key === "ArrowDown";
    if (resultsOpen) {
      const checkboxes = resultsRef.current?.querySelectorAll<HTMLInputElement>("input");
      checkboxes?.item(first ? 0 : checkboxes.length - 1)?.focus();
    } else {
      pendingFocus.current = first ? "first" : "last";
      setPanel("results");
    }
  }

  function handleResultKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const checkboxes = Array.from(
      resultsRef.current?.querySelectorAll<HTMLInputElement>("input") ?? [],
    );
    const index = checkboxes.indexOf(event.currentTarget);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    checkboxes[next]?.focus();
  }

  function renderSelection({ species, label }: (typeof chosen)[number]) {
    const name = species.Scientific_Name;
    const unavailable = !counts.has(name);
    const accessibleName = t("removeSpecies") + " " + label;
    return (
      <button
        type="button"
        key={name}
        aria-label={unavailable ? accessibleName + " · " + t("speciesUnavailable") : accessibleName}
        title={unavailable ? label + " · " + t("speciesUnavailable") : label}
        className={cn(
          "inline-flex min-w-0 max-w-48 items-center gap-1.5 rounded-full border px-2.5 py-1 text-start text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          unavailable
            ? "border-dashed text-muted-foreground"
            : "border-primary/20 bg-primary/10 hover:bg-primary/15",
        )}
        onClick={() => {
          onToggle(name);
          if (panel === "selected" && hiddenSelections.length > 1) {
            moreRef.current?.focus();
          } else {
            if (panel === "selected") setPanel(null);
            searchRef.current?.focus();
          }
        }}
      >
        <span className="truncate" dir="auto">
          {label}
        </span>
        {unavailable && <span className="shrink-0 tabular-nums">{formatCount.format(0)}</span>}
        <X aria-hidden="true" className="h-3 w-3 shrink-0" />
      </button>
    );
  }

  return (
    <div
      ref={pickerRef}
      role="search"
      aria-label={t("searchSpeciesByName")}
      className="relative z-20 flex min-w-0 shrink-0 flex-col gap-x-3 gap-y-2 border-b bg-background px-4 py-2 sm:flex-row sm:items-center"
      onKeyDown={(event) => {
        if (event.key === "Tab" && panel) {
          requestAnimationFrame(() => {
            if (!pickerRef.current?.contains(document.activeElement)) setPanel(null);
          });
        }
        if (event.key !== "Escape" || !panel) return;
        event.preventDefault();
        event.stopPropagation();
        setPanel(null);
        if (panel === "selected") moreRef.current?.focus();
        else searchRef.current?.focus();
      }}
    >
      <div className="relative flex w-full min-w-0 gap-1 sm:w-72 sm:shrink-0">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            value={query}
            onClick={() => setPanel("results")}
            onChange={(event) => {
              onQueryChange(event.target.value);
              setPanel("results");
            }}
            onKeyDown={handleSearchKey}
            placeholder={t("searchSpeciesByName")}
            aria-label={t("searchSpeciesByName")}
            aria-controls={resultsOpen ? resultsId : undefined}
            className="h-9 pe-8 ps-8"
          />
          {query && (
            <button
              type="button"
              className="absolute inset-y-0 end-0 flex w-8 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t("clearSpeciesSearch")}
              onClick={() => {
                onQueryChange("");
                setPanel("results");
                searchRef.current?.focus();
              }}
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label={t("speciesResults")}
          aria-expanded={resultsOpen}
          aria-controls={resultsOpen ? resultsId : undefined}
          onClick={() => setPanel(resultsOpen ? null : "results")}
          className={cn(
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-input hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            resultsOpen && "bg-muted",
          )}
        >
          <ChevronDown aria-hidden="true" className={cn("h-4 w-4", resultsOpen && "rotate-180")} />
        </button>

        {resultsOpen && (
          <div
            id={resultsId}
            role="group"
            aria-labelledby={resultsId + "-heading"}
            className="absolute start-0 top-full z-10 mt-1 w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-lg border bg-white text-slate-800 shadow-sm"
          >
            <div className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">
              <span id={resultsId + "-heading"} role="status">
                {formatCount.format(matches.length)} {t("speciesResults")}
              </span>
            </div>
            <div
              ref={resultsRef}
              className="max-h-[min(21rem,48dvh)] space-y-0.5 overflow-y-auto overscroll-contain p-1"
            >
              {matches.length === 0 && (
                <p className="px-2 py-3 text-sm text-muted-foreground">{t("noMatchingSpecies")}</p>
              )}
              {matches.map(({ species, label }, index) => {
                const name = species.Scientific_Name;
                const checked = selected.has(name);
                return (
                  <label
                    key={name}
                    className={cn(
                      "grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-3 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring",
                      checked ? "bg-[#F0FDF4]" : "bg-white hover:bg-[#F8FAFC]",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-primary"
                      tabIndex={index === 0 ? 0 : -1}
                      aria-label={label}
                      aria-describedby={resultsId + "-count-" + index}
                      checked={checked}
                      onKeyDown={handleResultKey}
                      onChange={() => onToggle(name)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5 text-start [overflow-wrap:anywhere]">
                      <span className="text-[15px] font-medium leading-[18px] text-[#1E293B]">
                        <bdi>{label}</bdi>
                      </span>
                      <span className="text-[13px] italic leading-4 text-[#64748B]">
                        <bdi dir="ltr">{name}</bdi>
                        {species.taxonRank === "subspecies" && " · " + t("subspecies")}
                      </span>
                    </span>
                    <span
                      id={resultsId + "-count-" + index}
                      className={cn(
                        "inline-flex min-w-8 items-center justify-center rounded-full px-2 py-0.5 text-xs font-medium leading-4 tabular-nums",
                        checked ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#F1F5F9] text-[#475569]",
                      )}
                    >
                      {formatCount.format(counts.get(name) ?? 0)}
                      <span className="sr-only">{" " + t("observationCount")}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {chosen.length > 0 && (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {chosen.slice(0, VISIBLE_SELECTIONS).map(renderSelection)}
          {hiddenSelections.length > 0 && (
            <div className="relative shrink-0">
              <button
                ref={moreRef}
                type="button"
                aria-expanded={panel === "selected"}
                aria-controls={panel === "selected" ? selectionsId : undefined}
                onClick={() => setPanel(panel === "selected" ? null : "selected")}
                className="rounded-full border px-2 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                + {formatCount.format(hiddenSelections.length)} {t("moreSelectedSpecies")}
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              onClear();
              if (panel === "selected") setPanel(null);
              searchRef.current?.focus();
            }}
            className="shrink-0 rounded px-1.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("clearSelectedSpecies")}
          </button>
          {panel === "selected" && hiddenSelections.length > 0 && (
            <div
              id={selectionsId}
              role="group"
              aria-label={t("selectedSpeciesLabel")}
              className="absolute end-4 top-full z-10 mt-1 flex max-h-[min(18rem,40dvh)] w-[min(20rem,calc(100vw-2rem))] flex-col items-start gap-1 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg"
            >
              {hiddenSelections.map(renderSelection)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
