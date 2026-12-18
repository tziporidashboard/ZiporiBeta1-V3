"""Prepare a dates-only private copy and a verified, privacy-safe dashboard snapshot."""
import argparse
import calendar
import csv
from collections import Counter
from datetime import date, datetime, timezone, timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
from pathlib import Path
import re
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

COLUMNS = (
    "composite_id originalRecordId source_url observed_on latitude longitude quality_grade "
    "user_login user_name user_verified user_category user_category_he user_subcategory "
    "user_subcategory_he scientific_name hebrew_name english_name taxa_category_he "
    "taxa_category_en is_invasive is_rare is_generic"
).split()
CSV_NAME = "zipori-observations.csv"
METADATA_NAME = "zipori-observation-metadata.json"
GROUPS = {"Plantae": "plants", "Insecta": "arthropods", "Arachnida": "arthropods"}
CLOCK = re.compile(
    r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s]+(\d{1,2}):(\d{1,2})"
    r"(?::(\d{1,2})(\.\d+)?)?\s*(AM|PM)?\s*(Z|[+-]\d{2}:?\d{2})?", re.I
)
JS_CLOCK = re.compile(
    r"\w{3} (\w{3}) (\d{1,2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT\s*([+-]\d{4}) \(.*\)"
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def file_sha(path):
    return sha256(path.read_bytes()).hexdigest()


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle, strict=True)
        require(reader.fieldnames == COLUMNS, "Unexpected observation CSV schema")
        rows = list(reader)
    require(all(None not in row and None not in row.values() for row in rows), "Malformed observation row")
    return rows


def write_csv(path, rows, columns, encoding="utf-8"):
    with path.open("w", encoding=encoding, newline="") as handle:
        writer = csv.DictWriter(handle, columns, lineterminator="\r\n")
        writer.writeheader()
        writer.writerows(rows)


def source_clock(raw):
    text = (raw or "").strip()
    if match := CLOCK.fullmatch(text):
        year, month, day, hr, minute, sec, fraction, half, offset = match.groups()
        hour = int(hr)
        if half:
            require(1 <= hour <= 12, "Invalid 12-hour clock")
            hour = hour % 12 + (12 if half.upper() == "PM" else 0)
        stamp = datetime(int(year), int(month), int(day), hour, int(minute), int(sec or 0),
                         int(((fraction or "")[1:] + "000000")[:6]))
        precision = "seconds" if sec else "minutes"
    elif match := JS_CLOCK.fullmatch(text):
        month, day, year, hour, minute, sec, offset = match.groups()
        stamp = datetime(int(year), list(calendar.month_abbr).index(month), int(day),
                         int(hour), int(minute), int(sec))
        precision = "seconds"
    else:
        return None, None
    if offset:
        stamp = datetime.fromisoformat(stamp.isoformat() + offset.upper())
    return stamp, precision


def observed_value(api, manual):
    day = api.get("observed_on")
    try:
        day = date.fromisoformat(day or "").isoformat()
    except ValueError:
        return "", "date_unverified"
    raw = api.get("time_observed_at")
    if not raw:
        try:
            supplied = date.fromisoformat((api.get("observed_on_string") or "").strip().replace("/", "-"))
        except ValueError:
            supplied = None
        return day, "date_only_source" if not supplied or str(supplied) == day else "date_only_conflict"
    try:
        stamp = datetime.fromisoformat(raw)
        require(stamp.utcoffset() is not None, "Missing UTC offset")
        zone_name = api.get("observed_time_zone")
        try:
            zone = ZoneInfo(zone_name) if zone_name else stamp.tzinfo
        except ZoneInfoNotFoundError:
            zone = stamp.tzinfo
        local = stamp.astimezone(zone)
        if str(local.date()) != day or stamp.utcoffset() != local.utcoffset():
            return day, "date_only_conflict"
        if manual and (
            manual["displayed_observer"] == (api.get("user") or {}).get("login")
            and manual["displayed_date"] == day
            and manual["displayed_time"] == local.strftime("%H:%M")
            and manual["time_zone_label"] == local.tzname()
        ):
            return f"{day} {manual['displayed_time']}", "reviewed_display_minutes"
        text, precision = source_clock(api.get("observed_on_string"))
        if text is None:
            return day, "date_only_unverified_clock"
        if text.tzinfo:
            text = text.astimezone(zone).replace(tzinfo=None)
        local = local.replace(tzinfo=None)
        expected = local.replace(second=0, microsecond=0) if precision == "minutes" else local
        if text != expected:
            return day, "date_only_conflict"
        return local.isoformat(sep=" ", timespec=precision), f"verified_{precision}"
    except (ValueError, TypeError, OverflowError):
        return day, "date_only_unverified_clock"


def read_api(directory):
    by_uuid = {}
    ids = {}
    for path in sorted(directory.glob("*.json")):
        packet = read_json(path)
        if packet["status"] != 200:
            continue
        checked_at = datetime.fromisoformat(packet["retrieved_utc"])
        require(checked_at.utcoffset() is not None, f"Invalid API timestamp in {path.name}")
        for api in packet["rows"]:
            uuid = api["uuid"]
            record_id = api["id"]
            require(uuid and type(record_id) is int and record_id > 0, "Invalid iNaturalist identity")
            require(ids.setdefault(record_id, uuid) == uuid, f"Conflicting UUID for iNaturalist {record_id}")
            prior = by_uuid.get(uuid)
            require(not prior or prior[0]["id"] == record_id, f"Conflicting iNaturalist ID for {uuid}")
            if not prior or checked_at > prior[1]:
                by_uuid[uuid] = api, checked_at, packet["url"]
    return by_uuid


def location_status(row, api, checked_at, release_time):
    if release_time - checked_at > timedelta(days=2) or checked_at > release_time + timedelta(minutes=5):
        return "withheld_stale_evidence"
    if api.get("obscured") or any(api.get(field) not in (None, "open") for field in
                                  ("geoprivacy", "taxon_geoprivacy")):
        return "withheld_protected"
    if not all(field in api for field in ("obscured", "geoprivacy", "taxon_geoprivacy")):
        return "withheld_incomplete_evidence"
    geo = api.get("geojson") or {}
    coords = geo.get("coordinates") or []
    if geo.get("type") != "Point" or len(coords) != 2:
        return "withheld_no_public_point"
    try:
        lon, lat = [Decimal(str(x)) for x in coords]
        if (lat, lon) != (Decimal(row["latitude"]), Decimal(row["longitude"])):
            return "withheld_public_point_differs"
    except InvalidOperation:
        return "withheld_invalid_public_point"
    return "public_point_verified"


def validate_sources(rows):
    platform_ids, uuids = set(), set()
    for row in rows:
        identity = row["composite_id"]
        require(re.fullmatch(r"ai4biodiversity\.haifa\.ac\.il_[1-9]\d*", identity)
                and identity not in platform_ids, f"Invalid or duplicate platform ID {identity}")
        platform_ids.add(identity)
        require(row["scientific_name"].strip() and row["quality_grade"] in
                {"research", "needs_id", "casual"}, f"Invalid professional field for {identity}")
        require(all(row[name] in {"0", "1"} for name in ("is_invasive", "is_rare", "is_generic"))
                and not row["is_invasive"] == row["is_rare"] == "1", f"Invalid classification flags for {identity}")
        if row["user_verified"] == "expert":
            require(row["originalRecordId"] in ("", "NULL")
                    and row["user_category"] == row["user_subcategory"] == "Professional Monitoring",
                    f"Invalid MERLIN source fields for {identity}")
        else:
            uuid = row["originalRecordId"]
            require(row["user_verified"] == "contributor" and str(UUID(uuid)) == uuid
                    and uuid not in uuids and row["user_login"].strip(), f"Invalid iNaturalist identity for {identity}")
            uuids.add(uuid)
    return uuids


def audit_rows(source, processed, public, audit):
    require(len(source) == len(processed) == len(public), "Unexpected membership change")
    for old, fresh, web in zip(source, processed, public, strict=True):
        identity = old["composite_id"]
        edits = {col for col in COLUMNS if old[col] != fresh[col]}
        exposure = {col for col in COLUMNS if fresh[col] != web[col]}
        if old["user_verified"] == "expert":
            require(not edits and not exposure, f"MERLIN row changed: {identity}")
        else:
            require(edits <= {"observed_on"}, f"A professional value changed for {identity}")
            require(exposure <= {"latitude", "longitude", "source_url"}, f"Unexpected public projection edit for {identity}")
            if exposure:
                require(web["latitude"] == web["longitude"] == "", f"Incomplete location withholding for {identity}")
                require("source_url" not in exposure or web["source_url"] == "", f"Unverified media link for {identity}")
    require(len(audit) == sum(r["user_verified"] == "contributor" for r in processed), "Date audit incomplete")


def prepare(args):
    source = read_csv(args.source)
    uuids = validate_sources(source)
    current_captures = read_api(args.api)
    captures = read_api(args.prior_api) if args.prior_api else {}
    captures.update(current_captures)
    baseline = read_json(args.baseline_metadata)["inaturalist"] if args.baseline_metadata else {}
    taxonomy = read_json(args.taxon_evidence) if args.taxon_evidence else {}
    review = read_json(args.review) if args.review else {}
    manual = {str(r["inaturalist_id"]): r for r in review.get("records", [])
              if review.get("mapping_confirmed_by_user")}
    expected_experts = read_csv(args.reviewed_merlin)
    require({r["composite_id"]: r for r in source if r["user_verified"] == "expert"}
            == {r["composite_id"]: r for r in expected_experts}, "MERLIN differs from the reviewed source")
    args.audit.mkdir(parents=True, exist_ok=True)
    release_time = datetime.now(timezone.utc)
    processed, public, audit, blocked = [], [], [], []
    counts, location_counts, month_counts = Counter(), Counter(), Counter()
    inaturalist = {}
    processed_file = args.audit / args.processed_name
    for row in source:
        fresh, web = row.copy(), row.copy()
        if row["user_verified"] == "contributor":
            uuid = row["originalRecordId"]
            match = captures.get(uuid)
            if not match:
                blocked.append({"uuid":uuid, "composite_id":row["composite_id"], "reason":"API identity/date unavailable"})
                continue
            api, checked_at, url = match
            identity = str(api["id"])
            require(not baseline.get(uuid) or baseline[uuid]["id"] == identity, f"Dashboard ID changed for {uuid}")
            require((api.get("user") or {}).get("login") == row["user_login"], f"Observer identity differs for {identity}")
            value, decision = observed_value(api, manual.get(identity))
            if not value:
                blocked.append({"uuid":uuid, "composite_id":row["composite_id"], "reason":decision})
                continue
            counts[decision] += 1
            counts["corrected_dates"] += value != row["observed_on"]
            counts["corrected_calendar_days"] += value[:10] != row["observed_on"][:10]
            month_counts[value[:7]] += 1
            current_available = uuid in current_captures
            loc_status = location_status(row, api, checked_at, release_time) if current_available else "withheld_record_not_returned"
            location_counts[loc_status] += 1
            info = {"id":identity}
            if loc_status != "public_point_verified":
                web["latitude"] = web["longitude"] = ""
                info["locationWithheld"] = True
                if not current_available:
                    web["source_url"] = ""
            evidence = (api.get("taxon") or taxonomy.get(uuid) or {})
            if row["taxa_category_en"] == "Other Species" and (
                row["scientific_name"].casefold().strip() == (evidence.get("name") or "").casefold().strip()
            ):
                filter_group = GROUPS.get(evidence.get("iconic_taxon_name"))
                if filter_group:
                    info["filterGroup"] = filter_group
            inaturalist[uuid] = info
            fresh["observed_on"] = web["observed_on"] = value
            audit.append({
                "observation_id":identity, "uuid":uuid, "composite_id":row["composite_id"],
                "input_observed_on":row["observed_on"], "output_observed_on":value, "decision":decision,
                "api_observed_on":api.get("observed_on"), "api_time_observed_at":api.get("time_observed_at"),
                "api_observed_on_string":api.get("observed_on_string"), "api_observed_time_zone":api.get("observed_time_zone"),
                "api_created_at":api.get("created_at"), "api_retrieved_utc":checked_at.isoformat(),
                "review_sha256":manual.get(identity, {}).get("screenshot_sha256") if decision == "reviewed_display_minutes" else "",
                "location_decision":loc_status, "current_api_available":current_available, "source_url":f"https://api.inaturalist.org/v1/observations/{identity}",
            })
        processed.append(fresh)
        public.append(web)

    if blocked:
        write_csv(args.audit / "unverified-observation-days.csv", blocked, ["uuid","composite_id","reason"])
    require(not blocked, f"{len(blocked)} observation days could not be verified")
    require(set(inaturalist) == uuids and audit, "iNaturalist verification incomplete")
    audit_rows(source, processed, public, audit)
    write_csv(processed_file, processed, COLUMNS)
    write_csv(args.audit / "observation-date-audit.csv", audit, list(audit[0]))
    unresolved = [r for r in audit if r["decision"].startswith("date_only")]
    write_csv(args.audit / "dates-without-verified-time.csv", unresolved, list(audit[0]))
    args.output.mkdir(parents=True, exist_ok=True)
    out_csv = args.output / CSV_NAME
    write_csv(out_csv, public, COLUMNS, encoding="utf-8-sig")
    require(read_csv(processed_file) == processed and read_csv(out_csv) == public, "CSV roundtrip changed data")
    withheld_count = sum(bool(r.get("locationWithheld")) for r in inaturalist.values())
    metadata = {
        "version":2, "sourceSha256":file_sha(args.source), "processedSha256":file_sha(processed_file),
        "csvSha256":file_sha(out_csv), "privacyCheckedAt":max(r["api_retrieved_utc"] for r in audit),
        "counts":{"inaturalist":len(inaturalist), "merlin":len(expected_experts), "total":len(source)},
        "locationsWithheld":withheld_count, "inaturalist":inaturalist,
    }
    (args.output / METADATA_NAME).write_text(json.dumps(metadata,ensure_ascii=False,separators=(",",":"))+"\n", encoding="utf-8")
    report = {
        "counts":metadata["counts"], "source_sha256":metadata["sourceSha256"],
        "processed_sha256":metadata["processedSha256"], "public_sha256":metadata["csvSha256"],
        "date_decisions":dict(counts), "location_decisions":dict(location_counts),
        "unverified_days":len(blocked), "without_verified_time":len(unresolved),
        "merlin_rows_unchanged":len(expected_experts), "filter_subgroup_counts":dict(Counter(
            v["filterGroup"] for v in inaturalist.values() if "filterGroup" in v)),
        "months":dict(sorted(month_counts.items())),
    }
    (args.audit / "release-verification.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("source", "api", "audit", "output", "reviewed-merlin"):
        parser.add_argument("--" + key, type=Path, required=True)
    for key in ("baseline-metadata", "review", "taxon-evidence", "prior-api"):
        parser.add_argument("--" + key, type=Path)
    parser.add_argument("--processed-name", default="observations-dates-corrected.csv")
    prepare(parser.parse_args())
