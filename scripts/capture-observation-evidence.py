"""Download timestamp, identity, public location and taxon evidence from iNaturalist."""
import argparse
from datetime import datetime, timedelta, timezone
import csv
import json
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

FIELDS = (
    "id,uuid,observed_on,observed_on_string,time_observed_at,observed_time_zone,created_at,updated_at,"
    "geojson,geoprivacy,taxon_geoprivacy,obscured,user.login,taxon.name,taxon.iconic_taxon_name"
)


def batches(values, size):
    values = sorted(values)
    for start in range(0, len(values), size):
        yield values[start:start + size]


def download(field, selected, path):
    if path.exists():
        previous = json.loads(path.read_text(encoding="utf8"))
        if (
            previous["status"] == 200 and previous.get("selection") == selected
            and previous.get("field") == field and len(previous["rows"]) == len(selected)
            and datetime.now(timezone.utc) - datetime.fromisoformat(previous["retrieved_utc"]) < timedelta(hours=24)
        ):
            return previous["rows"]
    url = "https://api.inaturalist.org/v2/observations?" + urlencode({
        field: ",".join(selected), "per_page": 200, "fields": FIELDS,
    })
    for attempt in range(5):
        rows, status = [], 0
        try:
            request = Request(url, headers={
                "Accept": "application/json", "User-Agent": "ZiporiDashboardRelease/2.0",
                "Cache-Control": "no-cache",
            })
            with urlopen(request, timeout=40) as response:
                status = response.status
                rows = json.load(response)["results"]
            break
        except (HTTPError, URLError, TimeoutError) as error:
            status = getattr(error, "code", 0)
            if status not in (0, 429, 500, 502, 503, 504):
                break
            retry = error.headers.get("Retry-After") if status == 429 and error.headers else None
            time.sleep(float(retry) if retry and retry.isdigit() else 4 + attempt * 3)
    packet = {
        "field": field, "selection": selected, "status": status, "url": url,
        "retrieved_utc": datetime.now(timezone.utc).isoformat(), "rows": rows,
    }
    path.write_text(json.dumps(packet, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    if status != 200:
        raise RuntimeError(f"HTTP {status} while reading {path.name}")
    print(f"{path.name}: {len(rows)}/{len(selected)}", flush=True)
    time.sleep(1.1)
    return rows


def capture(args):
    with args.source.open(encoding="utf-8-sig", newline="") as handle:
        rows = [r for r in csv.DictReader(handle) if r["user_verified"] == "contributor"]
    uuids = {r["originalRecordId"] for r in rows}
    if len(uuids) != len(rows) or "" in uuids:
        raise ValueError("Invalid or duplicate contributor identifiers")
    known = json.loads(args.identity_metadata.read_text(encoding="utf-8-sig"))["inaturalist"]
    by_id = {known[u]["id"] for u in uuids if u in known}
    missing = set()
    captured = set()
    args.output.mkdir(parents=True, exist_ok=True)
    for number, selection in enumerate(batches(by_id, 160)):
        records = download("id", selection, args.output / f"id-{number:04}.json")
        captured.update(row["uuid"] for row in records)
    missing = uuids - captured
    for number, selection in enumerate(batches(missing, 45)):
        records = download("uuid", selection, args.output / f"uuid-{number:04}.json")
        captured.update(row["uuid"] for row in records)
    if uuids != captured:
        raise RuntimeError(f"Unverified identities: {len(uuids - captured)}. Preserve the API evidence and investigate.")
    print(f"Verified {len(captured)} identities", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("source", "identity-metadata", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    capture(parser.parse_args())
