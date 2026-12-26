import assert from "node:assert/strict";
import test from "node:test";
import Papa from "papaparse";
import { loadProductionModule, read } from "./helpers/observation-source.mjs";

const { getSpeciesOptions, indexSpeciesOptions, filterSpeciesOptions } = loadProductionModule(
  "src/lib/species-search.ts",
);
const rows = Papa.parse(read("dashboard-public/zipori-observations.csv"), {
  header: true,
  skipEmptyLines: true,
}).data;
const butterflies = new Map();
const counts = new Map();
for (const row of rows) {
  if (row.taxa_category_en !== "Butterflies" || row.is_generic !== "0") continue;
  butterflies.set(row.scientific_name, {
    Scientific_Name: row.scientific_name,
    Hebrew_Name: row.hebrew_name,
    English_Name: row.english_name,
  });
  counts.set(row.scientific_name, (counts.get(row.scientific_name) ?? 0) + 1);
}
const indexed = indexSpeciesOptions([...butterflies.values()], "he");
const query = (text) =>
  filterSpeciesOptions(indexed, text).map(({ species }) => species.Scientific_Name);

test("partial, multilingual and reordered searches find the reviewed butterfly names", () => {
  assert.deepEqual(query("לבנין"), [
    "Pieris brassicae",
    "Pieris rapae",
    "Pontia daplidice",
    "Belenois aurota",
  ]);
  for (const text of [
    "צנון",
    "לבנין הצ",
    "צנון לבנין",
    "Pieris rapae",
    "  PIERIS  RAPAE ",
    "Small White",
    "Small–White",
  ]) {
    assert.deepEqual(query(text), ["Pieris rapae"], text);
  }
  assert.deepEqual(query("דָנָאִית"), ["Danaus chrysippus"]);
  assert.deepEqual(query("Pieres raape"), []);
  assert.equal(counts.get("Pieris rapae"), 467);
  assert.equal(counts.get("Danaus chrysippus"), 151);
});

test("the picker sorts by its current language and falls back to scientific names", () => {
  const options = [
    { Scientific_Name: "Scientific C", Hebrew_Name: "אבג", English_Name: "Zebra" },
    { Scientific_Name: "Scientific A", Hebrew_Name: "תשר", English_Name: "Ant" },
    { Scientific_Name: "Scientific B", Hebrew_Name: "N/A", English_Name: "" },
  ];
  assert.deepEqual(
    indexSpeciesOptions(options, "he").map(({ label }) => label),
    ["אבג", "תשר", "Scientific B"],
  );
  assert.deepEqual(
    indexSpeciesOptions(options, "en").map(({ label }) => label),
    ["Ant", "Scientific B", "Zebra"],
  );
  assert.deepEqual(
    getSpeciesOptions({ birds: options, other: [options[1]] }, null).map(
      (option) => option.Scientific_Name,
    ),
    ["Scientific C", "Scientific A", "Scientific B"],
  );
  assert.deepEqual(getSpeciesOptions({ birds: options, other: [options[1]] }, "other"), [
    options[1],
  ]);
});

test("Hebrew quotation marks and hyphens normalize within an existing name", () => {
  const options = indexSpeciesOptions(
    [{ Scientific_Name: "Example scientific name", Hebrew_Name: "ג׳ון־דוגמה" }],
    "he",
  );
  for (const text of ["ג'ון דוגמה", "דוגמה גון", "דוגמה ג׳ון", "ג׳וֹן־דוּגְמָה"]) {
    assert.equal(filterSpeciesOptions(options, text).length, 1, text);
  }
});
