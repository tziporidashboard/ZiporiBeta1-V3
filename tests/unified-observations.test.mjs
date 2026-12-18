import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import Papa from "papaparse";
import { loadDirectDashboard } from "./helpers/merlin-direct-source.mjs";
import { evaluate, functionText, loadProductionModule, read, tree } from "./helpers/observation-source.mjs";

const module = loadProductionModule("src/lib/unified-observations.ts");
const {
  getTaxaGroup,
  getSpeciesClassification,
  getObservationTaxonDetails,
  getObservationSpeciesKey,
  matchesSpeciesSelection,
} = loadProductionModule("src/lib/observations-store.tsx");
const overrides = loadProductionModule("src/lib/observation-taxonomy-overrides.ts");
const completions = loadProductionModule("src/lib/observation-species-completions.ts");
const geo = loadProductionModule("src/lib/drawn-polygon.ts");
const monitoring = loadProductionModule("src/lib/monitoring-areas.ts");
const survey = loadProductionModule("src/lib/survey-polygons.ts");
const ast = tree(read("src/lib/observations-store.tsx"));
const [parseDate, parseTime] = evaluate(
  ["parseObservedOn", "parseObservedTime"].map((n) => functionText(ast, n)).join("\n") +
    "\nreturn [parseObservedOn, parseObservedTime];",
);
const parse = (text, metadata) => module.parseUnifiedObservations(text, metadata, parseDate, parseTime);

const csv = read("dashboard-public" + module.UNIFIED_CSV);
const metadata = JSON.parse(read("dashboard-public" + module.UNIFIED_METADATA));
const raw = Papa.parse(csv, { header: true, skipEmptyLines: true });
const active = parse(csv, metadata);
const byId = new Map(active.map((row) => [row.composite_id, row]));
const idFor = (row) =>
  row.user_verified === "expert"
    ? "expert_" + row.composite_id
    : "inat_" + metadata.inaturalist[row.originalRecordId].id;

test("the unified asset loads all 16,844 rows with their source identity and date precision", () => {
  assert.deepEqual(raw.errors, []);
  assert.deepEqual(metadata.counts, { inaturalist: 12751, merlin: 4093, total: 16844 });
  assert.equal(createHash("sha256").update(csv, "utf8").digest("hex"), metadata.csvSha256);
  assert.equal(active.length, 16844);
  assert.equal(byId.size, active.length);
  assert.deepEqual(active.map((row) => row.composite_id), raw.data.map(idFor));
  let dateOnly = 0;
  for (const row of raw.data) {
    const obs = byId.get(idFor(row));
    const [day, clock] = row.observed_on.split(" ");
    assert.equal(obs.observed_on.split("/").reverse().join("-"), day);
    assert.equal(obs.observed_time, clock);
    assert.equal(obs.quality_grade, row.quality_grade);
    if (obs.source === "inaturalist") {
      assert.equal(obs.source_url, "https://www.inaturalist.org/observations/" + obs.composite_id.slice(5));
      if (clock === undefined) dateOnly++;
    } else {
      assert.deepEqual(obs.professional_metadata.values, row);
    }
  }
  assert.equal(dateOnly, 47);
  assert.equal(byId.get("inat_410656308").observed_time, "00:09");
  assert.equal(byId.get("inat_357968826").observed_on, "19/05/2023");
});

test("source values take precedence over historical dictionaries and overrides on every row", () => {
  const groups = new Map();
  for (const row of raw.data) {
    const obs = byId.get(idFor(row));
    const source = obs.snapshotFields;
    const status = row.is_invasive === "1" ? "invasive" : row.is_rare === "1" ? "rare" : "other";
    assert.equal(obs.scientific_name, row.scientific_name);
    assert.equal(obs.common_name ?? "", row.hebrew_name);
    assert.deepEqual(getObservationTaxonDetails(obs), {
      name: row.hebrew_name || row.scientific_name,
      englishName: row.english_name,
      category: row.taxa_category_he,
      status,
      isGeneric: row.is_generic === "1",
    });
    assert.equal(getSpeciesClassification(obs), status === "other" ? "other_species" : status);
    assert.deepEqual(source.category, { he: row.taxa_category_he, en: row.taxa_category_en });
    assert.deepEqual(source.group, { he: row.user_category_he, en: row.user_category });
    assert.deepEqual(source.subgroup, { he: row.user_subcategory_he, en: row.user_subcategory });
    assert.equal(overrides.getObservationTaxonomyOverride(obs), null);
    assert.equal(completions.getObservationSpeciesCompletion(obs), undefined);
    assert.equal(matchesSpeciesSelection(obs, new Set([getObservationSpeciesKey(obs)])), row.is_generic === "0");
    if (source.filterGroup) {
      assert.equal(row.taxa_category_en, "Other Species");
      assert.equal(getTaxaGroup(obs), source.filterGroup);
    }
    if (row.user_category === "students") {
      assert.equal(obs.user_category, "local_communities");
      assert.equal(obs.user_subcategory, "student");
    }
    groups.set(row.user_subcategory, (groups.get(row.user_subcategory) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(groups), {
    students: 746,
    "Professional Monitoring": 4093,
    zevulun: 1654,
    "online communities": 9708,
    yizrael: 391,
    mechinistim: 252,
  });
  assert.equal(byId.get("inat_250920908").scientific_name, "Sporobolus borszczowii acuminatus");
});

test("the latest membership replaces the legacy snapshot without reintroducing older IDs", async () => {
  const old = await loadDirectDashboard();
  assert.deepEqual(old.errors, []);
  const previous = new Set(old.observations.map((row) => row.composite_id));
  assert.equal(previous.size, 16187);
  assert.equal(old.observations.filter((row) => !byId.has(row.composite_id)).length, 128);
  assert.equal(active.filter((row) => !previous.has(row.composite_id)).length, 785);
});

test("an incomplete identity map or a protected coordinate pair fails atomically", () => {
  const broken = structuredClone(metadata);
  const row = raw.data.find((item) => item.user_verified === "contributor" && item.latitude);
  const uuid = row.originalRecordId;
  delete broken.inaturalist[uuid];
  assert.throws(() => parse(csv, broken), /unified observation snapshot/);

  const protectedMetadata = structuredClone(metadata);
  protectedMetadata.inaturalist[uuid].locationWithheld = true;
  protectedMetadata.locationsWithheld += 1;
  assert.throws(() => parse(csv, protectedMetadata), /Protected location/);

  const safe = raw.data.map((item) =>
    item.originalRecordId === uuid ? { ...item, latitude: "", longitude: "" } : item,
  );
  const after = parse(Papa.unparse(safe, { columns: raw.meta.fields }), protectedMetadata);
  assert.equal(after.length, active.length);
  const hidden = after.find((item) => item.composite_id === idFor(row));
  assert.equal(hidden.latitude, null);
  assert.equal(hidden.longitude, null);
  const polygon = {
    type: "Polygon",
    coordinates: [[[35, 32], [36, 32], [36, 34], [35, 34], [35, 32]]],
  };
  assert.equal(geo.observationMatchesDrawnPolygon(hidden, polygon), false);
  assert.equal(monitoring.observationMatchesSelectedAreas(
    hidden, new Set(survey.SURVEY_AREA_KEYS), new Set(), new WeakMap()), true);
  assert.equal(monitoring.observationMatchesSelectedAreas(
    hidden, new Set(["other_areas"]), new Set(), new WeakMap()), false);
});


test("actual bilingual export retains authoritative names, group, classification and date values", async () => {
  const { exportObservations } = loadProductionModule("src/lib/export-observations.ts");
  const layers = JSON.parse(read("dashboard-public/monitoring-areas.geojson"));
  const membership = monitoring.buildObservationMonitoringAreaIndex(active, layers);
  const oldDocument = globalThis.document;
  const oldCreate = URL.createObjectURL;
  const oldRevoke = URL.revokeObjectURL;
  let output;
  globalThis.document = {
    createElement: () => ({ click() {}, remove() {} }),
    body: { appendChild() {} },
  };
  URL.createObjectURL = (blob) => ((output = blob), "blob:review");
  URL.revokeObjectURL = () => {};
  try {
    for (const lang of ["en", "he"]) {
      exportObservations(active, layers, membership, lang);
      const exported = Papa.parse(await output.text(), { header: true, skipEmptyLines: true });
      assert.deepEqual(exported.errors, []);
      assert.equal(exported.data.length, 16844);
      const column = (en, he) => lang === "en" ? en : he;
      for (const [index, row] of raw.data.entries()) {
        const actual = exported.data[index];
        const [day, time = ""] = row.observed_on.split(" ");
        assert.equal(actual[column("Observation ID", "מזהה תצפית")], idFor(row));
        assert.equal(actual[column("Observation Date", "תאריך תצפית")], day);
        assert.equal(actual[column("Observation Time", "שעת תצפית")], time);
        assert.equal(actual[column("Scientific Name", "שם מדעי")], row.scientific_name);
        assert.equal(actual[column("Common Name", "שם נפוץ")], lang === "en" ? row.english_name : row.hebrew_name);
        assert.equal(actual[column("Observer Group", "קבוצת צופה")], lang === "en" ? row.user_category : row.user_category_he);
        assert.equal(actual[column("Subgroup", "תת-קבוצה")], lang === "en" ? row.user_subcategory : row.user_subcategory_he);
        assert.equal(actual[column("Taxonomic Group", "קבוצה טקסונומית")], lang === "en" ? row.taxa_category_en : row.taxa_category_he);
        if (row.latitude === "") {
          assert.equal(actual[column("Latitude", "קו רוחב")], "");
          assert.equal(actual[column("Longitude", "קו אורך")], "");
          assert.equal(actual[column("Survey Area", "אזור סקר")], "");
        }
      }
    }
  } finally {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
    URL.createObjectURL = oldCreate;
    URL.revokeObjectURL = oldRevoke;
  }
});

test("currently unavailable public records retain IDs and dates with withheld locations and media", () => {
  assert.equal(metadata.locationsWithheld, 2);
  for (const id of ["156432180", "413965387"]) {
    const obs = byId.get("inat_" + id);
    assert.ok(obs);
    const row = raw.data.find((item) => idFor(item) === obs.composite_id);
    assert.equal(row.latitude, "");
    assert.equal(row.longitude, "");
    assert.equal(row.source_url, "");
    assert.equal(obs.latitude, null);
    assert.equal(obs.longitude, null);
  }
});
