import Papa from "papaparse";
import { MERLIN_COLUMNS, parseMerlinRows } from "./merlin-source";
import { readSnapshotFields, type SnapshotFilterGroup } from "./observation-snapshot-fields";
import type { Observation } from "./observations-store";

export const UNIFIED_CSV = "/zipori-observations.csv";
export const UNIFIED_METADATA = "/zipori-observation-metadata.json";

// Still used by the historical validation helpers and snapshots.
export type RetainedTaxonomyEvidence =
  { kind: "september" } | { kind: "verified-csv"; taxonId: number };

type IdentityMetadata = {
  id: string;
  locationWithheld?: true;
  filterGroup?: SnapshotFilterGroup;
};

type Metadata = {
  version: 2;
  sourceSha256: string;
  processedSha256: string;
  csvSha256: string;
  privacyCheckedAt: string;
  counts: { inaturalist: number; merlin: number; total: number };
  locationsWithheld: number;
  inaturalist: Record<string, IdentityMetadata>;
};

type ParseDate = (value: string, source: "unified" | "inaturalist" | "merlin") => string;
type ParseTime = (value: string) => string | undefined;

function isIdentity(value: IdentityMetadata | undefined): value is IdentityMetadata {
  return !!value && typeof value.id === "string" && /^[1-9]\d*$/.test(value.id) &&
    (value.locationWithheld === undefined || value.locationWithheld === true) &&
    (value.filterGroup === undefined || value.filterGroup === "plants" || value.filterGroup === "arthropods");
}

const LOCAL_SUBGROUPS = new Map([
  ["zevulun", "zevulun"],
  ["yizrael", "yizrael"],
  ["mechinistim", "mechnistim"],
]);

function contributorGroup(row: Record<string, string>): [string, string] {
  // The sidebar puts the student group under Local Communities. The original
  // group and bilingual labels are retained for CSV output and auditing.
  if (row.user_category === "students" && row.user_subcategory === "students") {
    return ["local_communities", "student"];
  }
  if (row.user_category === "online communities" && row.user_subcategory === "online communities") {
    return ["online_communities", "community"];
  }
  const local = LOCAL_SUBGROUPS.get(row.user_subcategory);
  if (row.user_category === "local communities" && local) return ["local_communities", local];
  throw new Error("Unknown contributor group in unified observation CSV");
}

/** One CSV supplies membership and professional values for both sources. */
export function parseUnifiedObservations(
  csv: string,
  metadata: unknown,
  parseDate: ParseDate,
  parseTime: ParseTime,
): Observation[] {
  const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true });
  const snapshot = metadata as Metadata | null;
  const count = snapshot?.counts;
  if (
    parsed.errors.length ||
    parsed.meta.fields?.length !== MERLIN_COLUMNS.length ||
    !MERLIN_COLUMNS.every((name, index) => parsed.meta.fields?.[index] === name) ||
    snapshot?.version !== 2 ||
    !count || ![count.inaturalist, count.merlin, count.total].every((n) => Number.isSafeInteger(n) && n > 0) ||
    count.inaturalist + count.merlin !== count.total ||
    parsed.data.length !== count.total ||
    !snapshot.inaturalist ||
    Object.keys(snapshot.inaturalist).length !== count.inaturalist ||
    !Number.isSafeInteger(snapshot.locationsWithheld) ||
    snapshot.locationsWithheld < 0 || snapshot.locationsWithheld > count.inaturalist
  ) {
    throw new Error("Invalid unified observation snapshot");
  }

  const keys = new Set<string>();
  const uuids = new Set<string>();
  const ids = new Set<string>();
  const merlin: Record<string, string>[] = [];
  let locationsWithheld = 0;
  const rows = parsed.data.map((row): Observation | null => {
    if (!/^ai4biodiversity\.haifa\.ac\.il_[1-9]\d*$/.test(row.composite_id) || keys.has(row.composite_id)) {
      throw new Error("Invalid or duplicate platform observation ID");
    }
    keys.add(row.composite_id);
    if (row.user_verified === "expert") {
      merlin.push(row);
      return null;
    }

    const uuid = row.originalRecordId;
    const identity = Object.hasOwn(snapshot.inaturalist, uuid) ? snapshot.inaturalist[uuid] : undefined;
    const date = parseDate(row.observed_on, "unified");
    const time = parseTime(row.observed_on);
    const localDay = date.split("/").reverse().join("-");
    const lat = row.latitude.trim() === "" ? null : Number(row.latitude);
    const lon = row.longitude.trim() === "" ? null : Number(row.longitude);
    if (
      row.user_verified !== "contributor" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uuid) ||
      !isIdentity(identity) || uuids.has(uuid) || ids.has(identity.id) ||
      !date || row.observed_on !== (time ? localDay + " " + time : localDay) ||
      !row.user_login.trim() || !["research", "needs_id", "casual"].includes(row.quality_grade)
    ) {
      throw new Error("Invalid unified iNaturalist record");
    }
    if (identity.locationWithheld) {
      if (lat !== null || lon !== null) throw new Error("Protected location present in snapshot");
      locationsWithheld++;
    } else if (
      lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon) ||
      Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)
    ) {
      throw new Error("Unverified unified observation location");
    }

    uuids.add(uuid);
    ids.add(identity.id);
    const [user_category, user_subcategory] = contributorGroup(row);
    return {
      composite_id: "inat_" + identity.id,
      source: "inaturalist",
      observed_on: date,
      observed_time: time,
      latitude: lat,
      longitude: lon,
      user_login: row.user_login,
      quality_grade: row.quality_grade,
      scientific_name: row.scientific_name,
      common_name: row.hebrew_name || undefined,
      iconic_taxon_name: "",
      taxon_order_name: "",
      user_category,
      user_subcategory,
      source_url: "https://www.inaturalist.org/observations/" + identity.id,
      snapshotFields: readSnapshotFields(row, identity.filterGroup),
    };
  });

  if (ids.size !== count.inaturalist || merlin.length !== count.merlin ||
      locationsWithheld !== snapshot.locationsWithheld) {
    throw new Error("Incomplete unified observation snapshot");
  }
  // Keep the input order, including the professional rows.
  const professionals = parseMerlinRows(merlin, parseDate, parseTime, true);
  let professionalIndex = 0;
  return rows.map((row) => row ?? professionals[professionalIndex++]);
}

export async function loadUnifiedObservations(parseDate: ParseDate, parseTime: ParseTime) {
  const [csv, metadata] = await Promise.all([fetch(UNIFIED_CSV), fetch(UNIFIED_METADATA)]);
  if (!csv.ok || !metadata.ok) throw new Error("Unable to load the unified observation snapshot");
  return parseUnifiedObservations(await csv.text(), await metadata.json(), parseDate, parseTime);
}
