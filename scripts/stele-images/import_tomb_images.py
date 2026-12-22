#!/usr/bin/env python3
"""Import generated stele illustrations into Supabase Storage + solda_tomb_images.

Source of truth for matching: final_matches.csv (file, excel_row, solda_id, method).
Images are read from the embedded images of steles_*.xlsx workbooks, converted
to WebP q80/method 6, uploaded without overwrite, and recorded idempotently.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import CancelledError, ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

from common import (
    BUCKET_NAME,
    DEFAULT_OUTPUT_DIR,
    ESTIMATED_DB_BYTES_PER_ROW,
    EXPECTED_TOTAL_IMAGES,
    TABLE_NAME,
    CsvLogWriter,
    ImageValidationError,
    StateWriter,
    SupabaseClient,
    SupabaseError,
    convert_image_bytes,
    find_workbooks,
    format_mb,
    get_supabase_config,
    load_final_matches,
    load_selection_file,
    load_state,
    load_steles_rows,
    resolve_data_paths,
    row_mismatches,
    safe_filename,
    sanitize_error,
    select_test_batch,
    storage_path_for,
    summarize_webp_sizes,
    write_json_atomic,
    write_selection_manifest,
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Import stele illustrations from steles_*.xlsx workbooks into Supabase. "
            "Reads credentials from SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY "
            "(or a git-ignored .env)."
        )
    )
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("STELE_DATA_DIR", "."),
        help="Directory containing final_matches.csv and steles_rows.csv (default: cwd or STELE_DATA_DIR).",
    )
    parser.add_argument(
        "--source-root",
        default=os.environ.get("STELE_SOURCE_ROOT"),
        help="Root directory containing steles_*.xlsx workbooks (default: --data-dir).",
    )
    parser.add_argument("--final-matches", default=None, help="Path to final_matches.csv.")
    parser.add_argument("--steles-rows", default=None, help="Path to steles_rows.csv.")
    parser.add_argument(
        "--output-dir",
        default=os.environ.get("STELE_OUTPUT_DIR", str(DEFAULT_OUTPUT_DIR)),
        help="Directory for logs, state files and summaries (default: .stele-import/).",
    )
    parser.add_argument("--state-file", default=None, help="Explicit state JSONL file.")
    parser.add_argument("--log-file", default=None, help="Explicit import_log.csv path.")
    parser.add_argument(
        "--batch-name",
        default=os.environ.get("STELE_BATCH_NAME", "steles-import"),
        help="Value stored in solda_tomb_images.import_batch (default: steles-import).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Maximum number of new rows to process in this run (0 = no limit).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and convert images without any Supabase write (no upload, no DB insert, no state advance).",
    )
    parser.add_argument(
        "--test-batch",
        action="store_true",
        help="Import the deterministic 50-soldier test batch (20 tomb type, 20 Fiche seulement, 10 QR).",
    )
    parser.add_argument(
        "--selection-file",
        default=None,
        help="CSV with file,excel_row columns to restrict the import to specific matched rows.",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify existing DB rows and public storage objects for the selection (no writes).",
    )
    parser.add_argument("--workers", type=int, default=8, help="Concurrent workers (default: 8).")
    parser.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout in seconds.")
    parser.add_argument("--max-retries", type=int, default=5, help="Retries for transient failures.")
    parser.add_argument(
        "--max-projected-storage-mb",
        type=float,
        default=900.0,
        help="Abort if extrapolated storage for 105,000 images exceeds this (MB, default 900).",
    )
    parser.add_argument(
        "--max-projected-db-mb",
        type=float,
        default=450.0,
        help="Abort if extrapolated total DB size exceeds this (MB, default 450).",
    )
    parser.add_argument(
        "--base-db-mb",
        type=float,
        default=float(os.environ.get("STELE_BASE_DB_MB", "0")),
        help="Known/estimated current DB usage before this batch (MB), used for DB guard.",
    )
    return parser.parse_args(argv)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def is_duplicate_upload_response(response) -> bool:
    if response.status_code == 409:
        return True
    text = (response.text or "").lower()
    return response.status_code in (400, 409) and (
        "duplicate" in text or "already exists" in text or "resource already exists" in text
    )


def fetch_public_object_bytes(client: SupabaseClient, storage_path: str) -> bytes | None:
    """Fetch a public object, retrying briefly on 404 after an upload race."""
    for attempt in range(3):
        response = client.public_get(storage_path)
        if response.status_code == 200:
            return response.content
        if response.status_code != 404:
            raise SupabaseError(
                f"public GET {storage_path} returned HTTP {response.status_code}",
                status_code=response.status_code,
            )
        if attempt < 2:
            time.sleep(0.3 * (attempt + 1))
    return None


def verify_existing_db_row(
    client: SupabaseClient,
    *,
    match: dict[str, Any],
    tomb_type: str | None,
    storage_path: str,
) -> tuple[dict[str, Any] | None, str | None]:
    row = client.fetch_tomb_row(match["solda_id"], 1)
    if row is not None:
        mismatches = row_mismatches(
            row,
            soldier_id=match["solda_id"],
            storage_path=storage_path,
            tomb_type=tomb_type,
            source_file=match["file"],
            source_row=match["excel_row"],
        )
        if mismatches:
            return None, "existing DB row mismatch: " + ", ".join(mismatches)
        return row, None
    other = client.fetch_tomb_row_by_source(match["file"], match["excel_row"])
    if other is not None:
        return None, (
            "source row already assigned to another soldier in solda_tomb_images: "
            f"{(other.get('soldier_id') or '')} != {match['solda_id']}"
        )
    return None, None


def insert_and_verify_db_row(
    client: SupabaseClient,
    *,
    match: dict[str, Any],
    tomb_type: str | None,
    storage_path: str,
    batch_name: str,
) -> tuple[bool, str | None]:
    """Insert the DB row and verify its stored values. Returns (inserted_new, error)."""
    inserted_rows = client.insert_tomb_row(
        soldier_id=match["solda_id"],
        storage_path=storage_path,
        tomb_type=tomb_type,
        position=1,
        source_file=match["file"],
        source_row=match["excel_row"],
        import_batch=batch_name,
    )
    if inserted_rows:
        row = inserted_rows[0]
        mismatches = row_mismatches(
            row,
            soldier_id=match["solda_id"],
            storage_path=storage_path,
            tomb_type=tomb_type,
            source_file=match["file"],
            source_row=match["excel_row"],
        )
        if mismatches:
            return False, "inserted DB row mismatch: " + ", ".join(mismatches)
        return True, None
    # on conflict do nothing returned no row: verify the existing row.
    row, error = verify_existing_db_row(
        client, match=match, tomb_type=tomb_type, storage_path=storage_path
    )
    if error:
        return False, error
    if row is None:
        return False, "DB insert returned no row and no existing row was found"
    return False, None


def process_row(
    client: SupabaseClient | None,
    *,
    match: dict[str, Any],
    raw_image: bytes,
    tomb_type: str | None,
    batch_name: str,
    dry_run: bool,
    stop_event: threading.Event,
) -> dict[str, Any]:
    key_file = match["file"]
    key_row = match["excel_row"]
    soldier_id = match["solda_id"]
    result: dict[str, Any] = {
        "file": key_file,
        "row": key_row,
        "soldier_id": soldier_id,
        "method": match.get("method", ""),
        "tomb_type": tomb_type,
        "warning": None,
        "webp_bytes": 0,
        "uploaded_new": False,
        "inserted_db": False,
        "existing_object": False,
    }

    if stop_event.is_set():
        return {**result, "status": "aborted", "error": "import aborted by safety guard"}

    try:
        converted = convert_image_bytes(raw_image)
    except ImageValidationError as exc:
        return {**result, "status": "error_image_decode", "error": sanitize_error(exc)}
    except Exception as exc:  # defensive: continue with other rows
        return {
            **result,
            "status": "error_image_decode",
            "error": sanitize_error(f"{type(exc).__name__}: {exc}"),
        }

    result["webp_bytes"] = len(converted.webp)
    result["warning"] = converted.warning
    if dry_run:
        result["status"] = "dry_run_ok"
        result["error"] = ""
        return result

    assert client is not None
    storage_path = storage_path_for(soldier_id, 1)
    result["storage_path"] = storage_path

    try:
        if stop_event.is_set():
            return {**result, "status": "aborted", "error": "import aborted by safety guard"}

        uploaded_new = False
        existing_object = False
        upload_error: str | None = None
        try:
            response = client.upload_object(storage_path, converted.webp)
            if 200 <= response.status_code < 300:
                uploaded_new = True
            elif is_duplicate_upload_response(response):
                existing_object = True
            else:
                upload_error = (
                    f"upload failed (HTTP {response.status_code}): "
                    f"{client._error_detail(response)}"
                )
        except SupabaseError as exc:
            # The upload may have succeeded even if the response was lost; check
            # whether the exact object is already publicly available before failing.
            existing_bytes = fetch_public_object_bytes(client, storage_path)
            if existing_bytes is None:
                upload_error = sanitize_error(exc)
            elif existing_bytes == converted.webp:
                existing_object = True
            else:
                upload_error = "existing object differs from generated WebP"

        if upload_error is not None:
            return {**result, "status": "error_upload", "error": upload_error}

        if existing_object or not uploaded_new:
            existing_bytes = fetch_public_object_bytes(client, storage_path)
            if existing_bytes is None:
                return {
                    **result,
                    "status": "error_upload",
                    "error": "object reported as existing but not publicly readable",
                }
            if existing_bytes != converted.webp:
                return {
                    **result,
                    "status": "error_upload",
                    "error": (
                        f"existing object differs from generated WebP "
                        f"({len(existing_bytes)} bytes vs {len(converted.webp)} bytes)"
                    ),
                }
            result["existing_object"] = True

        if existing_object or not uploaded_new:
            row, verify_error = verify_existing_db_row(
                client,
                match=match,
                tomb_type=tomb_type,
                storage_path=storage_path,
            )
            if verify_error:
                return {**result, "status": "error_db_verify", "error": verify_error}
            if row is not None:
                result["status"] = "skipped_existing"
                result["error"] = ""
                return result
            # Object exists but DB row is missing (for example crash between steps):
            # insert it now.
            if not inserted_new_safe(
                client,
                match=match,
                tomb_type=tomb_type,
                storage_path=storage_path,
                batch_name=batch_name,
                result=result,
            ):
                return result
            row, verify_error = verify_existing_db_row(
                client,
                match=match,
                tomb_type=tomb_type,
                storage_path=storage_path,
            )
            if verify_error or row is None:
                return {
                    **result,
                    "status": "error_db_verify",
                    "error": verify_error or "DB row missing after repair insert",
                }
            result["status"] = "repaired_existing"
            result["error"] = ""
            return result

        # New upload: insert DB row (idempotent via unique constraints).
        try:
            inserted_rows = client.insert_tomb_row(
                soldier_id=soldier_id,
                storage_path=storage_path,
                tomb_type=tomb_type,
                position=1,
                source_file=key_file,
                source_row=key_row,
                import_batch=batch_name,
            )
        except SupabaseError as exc:
            # DB write may have succeeded despite an error response/timeout.
            row, verify_error = verify_existing_db_row(
                client,
                match=match,
                tomb_type=tomb_type,
                storage_path=storage_path,
            )
            if row is not None and verify_error is None:
                result["uploaded_new"] = True
                result["inserted_db"] = True
                result["status"] = "inserted"
                result["error"] = ""
                return result
            return {
                **result,
                "uploaded_new": True,
                "status": "error_db_insert",
                "error": sanitize_error(exc),
            }

        if inserted_rows:
            row = inserted_rows[0]
            mismatches = row_mismatches(
                row,
                soldier_id=soldier_id,
                storage_path=storage_path,
                tomb_type=tomb_type,
                source_file=key_file,
                source_row=key_row,
            )
            if mismatches:
                return {
                    **result,
                    "uploaded_new": True,
                    "status": "error_db_verify",
                    "error": "inserted DB row mismatch: " + ", ".join(mismatches),
                }
            result["uploaded_new"] = True
            result["inserted_db"] = True
            result["status"] = "inserted"
            result["error"] = ""
            return result

        # Insert was ignored due to an existing unique row.
        row, verify_error = verify_existing_db_row(
            client,
            match=match,
            tomb_type=tomb_type,
            storage_path=storage_path,
        )
        if verify_error or row is None:
            return {
                **result,
                "uploaded_new": True,
                "status": "error_db_verify",
                "error": verify_error or "DB insert was ignored and no existing row was found",
            }
        result["uploaded_new"] = True
        result["status"] = "verified_existing"
        result["error"] = ""
        return result
    except SupabaseError as exc:
        return {**result, "status": "error_network", "error": sanitize_error(exc)}
    except Exception as exc:  # continue after individual errors
        return {
            **result,
            "status": "error_internal",
            "error": sanitize_error(f"{type(exc).__name__}: {exc}"),
        }


def inserted_new_safe(
    client: SupabaseClient,
    *,
    match: dict[str, Any],
    tomb_type: str | None,
    storage_path: str,
    batch_name: str,
    result: dict[str, Any],
) -> bool:
    """Helper used when object exists but DB row is missing."""
    try:
        inserted_new, error = insert_and_verify_db_row(
            client,
            match=match,
            tomb_type=tomb_type,
            storage_path=storage_path,
            batch_name=batch_name,
        )
    except SupabaseError as exc:
        result.update(
            status="error_db_insert",
            error=sanitize_error(exc),
            existing_object=True,
        )
        return False
    if error:
        result.update(status="error_db_verify", error=error, existing_object=True)
        return False
    result["inserted_db"] = bool(inserted_new)
    result["existing_object"] = True
    return True


def verify_selection(
    client: SupabaseClient,
    *,
    selected: list[dict[str, Any]],
    steles: dict[tuple[str, int], dict[str, Any]],
    completed_state: dict[tuple[str, int], dict[str, Any]],
    limit: int,
    log: CsvLogWriter,
    workers: int,
) -> tuple[Counter, int]:
    statuses: Counter = Counter()
    errors = 0
    rows = selected[:limit] if limit and limit > 0 else selected

    def check_one(match: dict[str, Any]) -> dict[str, Any]:
        key = (match["file"], match["excel_row"])
        st = steles.get(key)
        base = {
            "file": match["file"],
            "row": match["excel_row"],
            "soldier_id": match["solda_id"],
            "status": "",
            "error": "",
        }
        if st is None:
            return {**base, "status": "error_missing_steles_row", "error": "no steles_rows.csv entry"}
        tomb_type = st["tomb_type"]
        expected_path = storage_path_for(match["solda_id"], 1)
        try:
            row = client.fetch_tomb_row(match["solda_id"], 1)
            if row is None:
                other = client.fetch_tomb_row_by_source(match["file"], match["excel_row"])
                if other is not None:
                    return {
                        **base,
                        "status": "error_db_mismatch",
                        "error": (
                            "source row mapped to another soldier: "
                            f"{(other.get('soldier_id') or '')}"
                        ),
                    }
                return {**base, "status": "error_missing_db_row", "error": "no DB row"}
            mismatches = row_mismatches(
                row,
                soldier_id=match["solda_id"],
                storage_path=expected_path,
                tomb_type=tomb_type,
                source_file=match["file"],
                source_row=match["excel_row"],
            )
            if mismatches:
                return {
                    **base,
                    "status": "error_db_mismatch",
                    "error": ", ".join(mismatches),
                }
            head = client.public_head(expected_path)
            if head.status_code != 200:
                return {
                    **base,
                    "status": "error_missing_object",
                    "error": f"public HEAD returned HTTP {head.status_code}",
                }
            content_type = (head.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if content_type != "image/webp":
                return {
                    **base,
                    "status": "error_invalid_object",
                    "error": f"unexpected Content-Type {content_type!r}",
                }
            length_header = head.headers.get("Content-Length")
            length = int(length_header) if length_header and length_header.isdigit() else None
            if length is None or length <= 0 or length >= 1024 * 1024:
                return {
                    **base,
                    "status": "error_invalid_object",
                    "error": f"unexpected Content-Length {length_header!r}",
                }
            state_record = completed_state.get(key)
            if state_record is not None:
                expected_bytes = state_record.get("webp_bytes")
                if expected_bytes is not None and length != int(expected_bytes):
                    return {
                        **base,
                        "status": "error_object_size_mismatch",
                        "error": f"object is {length} bytes, state expected {expected_bytes}",
                    }
            return {**base, "status": "verified", "error": ""}
        except SupabaseError as exc:
            return {**base, "status": "error_verify", "error": sanitize_error(exc)}
        except Exception as exc:
            return {
                **base,
                "status": "error_internal",
                "error": sanitize_error(f"{type(exc).__name__}: {exc}"),
            }

    if workers <= 1:
        for match in rows:
            result = check_one(match)
            status = result["status"]
            statuses[status] += 1
            if status.startswith("error_"):
                errors += 1
                print(
                    f"[verify] {result['file']} row {result['row']} "
                    f"({result['soldier_id']}): {status} - {result['error']}",
                    file=sys.stderr,
                )
            log.write(result["file"], result["row"], result["soldier_id"], status, result["error"])
        return statuses, errors

    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(check_one, match) for match in rows]
        for future in as_completed(futures):
            result = future.result()
            status = result["status"]
            statuses[status] += 1
            if status.startswith("error_"):
                errors += 1
                print(
                    f"[verify] {result['file']} row {result['row']} "
                    f"({result['soldier_id']}): {status} - {result['error']}",
                    file=sys.stderr,
                )
            log.write(result["file"], result["row"], result["soldier_id"], status, result["error"])
    return statuses, errors


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.limit < 0:
        raise SystemExit("--limit must be >= 0")
    if args.workers < 1:
        raise SystemExit("--workers must be >= 1")
    if args.test_batch and args.selection_file:
        raise SystemExit("Use either --test-batch or --selection-file, not both")
    if args.verify and args.dry_run:
        raise SystemExit("Use either --verify or --dry-run, not both")

    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    safe_batch = safe_filename(args.batch_name)
    log_path = Path(args.log_file).expanduser().resolve() if args.log_file else output_dir / "import_log.csv"
    state_path = (
        Path(args.state_file).expanduser().resolve()
        if args.state_file
        else output_dir / f"import_state_{safe_batch}.jsonl"
    )
    summary_path = output_dir / f"import_summary_{safe_batch}.json"

    data_dir, source_root, matches_path, steles_path = resolve_data_paths(
        Path(args.data_dir),
        Path(args.source_root) if args.source_root else None,
        Path(args.final_matches) if args.final_matches else None,
        Path(args.steles_rows) if args.steles_rows else None,
    )

    print(f"Loading matches: {matches_path}")
    matches = load_final_matches(matches_path)
    match_by_key = {(m["file"], m["excel_row"]): m for m in matches}
    print(f"  {len(matches)} matched rows validated (unique soldier ids and photo rows).")
    print(f"Loading stele metadata: {steles_path}")
    steles = load_steles_rows(steles_path)
    print(f"  {len(steles)} stele rows loaded.")

    if args.test_batch:
        selected = select_test_batch(matches, steles)
    elif args.selection_file:
        requested = load_selection_file(Path(args.selection_file).expanduser())
        selected = []
        for item in requested:
            key = (item["file"], item["excel_row"])
            match = match_by_key.get(key)
            if match is None:
                raise SystemExit(
                    f"Selection row {key} is not present in final_matches.csv; refusing to import it."
                )
            copy = dict(match)
            copy["test_category"] = item.get("category", "selection")
            selected.append(copy)
        selected.sort(key=lambda m: (m["file"], m["excel_row"]))
    else:
        selected = matches

    if args.test_batch or args.selection_file:
        manifest_path = output_dir / f"test_batch_selection_{safe_batch}.csv"
        write_selection_manifest(manifest_path, selected, steles)
        print(f"Selection manifest: {manifest_path}")

    mode = "verify" if args.verify else ("dry-run" if args.dry_run else "import")
    print(f"Mode: {mode} | batch: {args.batch_name} | selected: {len(selected)}")

    if args.dry_run:
        url, key = "", ""
        client: SupabaseClient | None = None
        completed_state: dict[tuple[str, int], dict[str, Any]] = {}
    else:
        url, key = get_supabase_config(require_credentials=True)
        client = SupabaseClient(
            url,
            key,
            timeout=args.timeout,
            max_retries=args.max_retries,
        )
        try:
            client.count_rows(TABLE_NAME)
            bucket_resp = client.request("GET", f"{url}/storage/v1/bucket/{BUCKET_NAME}")
            client.ensure_ok(bucket_resp, f"check storage bucket {BUCKET_NAME}")
            bucket_info = bucket_resp.json()
            if not bucket_info.get("public"):
                raise SystemExit(f"Storage bucket {BUCKET_NAME} is not public; aborting.")
        except SupabaseError as exc:
            raise SystemExit(f"Supabase preflight failed: {sanitize_error(exc)}") from exc
        completed_state = load_state(state_path)

    if args.verify:
        assert client is not None
        statuses: Counter = Counter()
        errors = 0
        with CsvLogWriter(log_path) as log:
            statuses, errors = verify_selection(
                client,
                selected=selected,
                steles=steles,
                completed_state=completed_state,
                limit=args.limit,
                log=log,
                workers=args.workers,
            )
        processed = sum(statuses.values())
        summary = {
            "batch_name": args.batch_name,
            "mode": "verify",
            "generated_at": utc_now(),
            "selected": len(selected),
            "processed": processed,
            "statuses": dict(sorted(statuses.items())),
            "errors": errors,
        }
        write_json_atomic(summary_path, summary)
        print("\n=== Verification summary ===")
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        print(f"Log: {log_path}")
        return 1 if errors else 0

    # Determine pending rows (state is never used or advanced in dry-run).
    pending: list[dict[str, Any]] = []
    skipped_state = 0
    for match in selected:
        key = (match["file"], match["excel_row"])
        record = completed_state.get(key)
        if record is not None and str(record.get("soldier_id", "")).lower() == match["solda_id"].lower():
            skipped_state += 1
            continue
        pending.append(match)
    if args.limit and args.limit > 0:
        pending = pending[: args.limit]

    print(f"Pending rows: {len(pending)} (already done in state: {skipped_state})")
    if pending:
        pending_by_file: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for match in pending:
            pending_by_file[match["file"]].append(match)
    else:
        pending_by_file = {}

    print(f"Resolving workbooks under: {source_root}")
    workbooks = find_workbooks(source_root)
    print(f"  {len(workbooks)} workbook(s) found.")

    stop_event = threading.Event()
    statuses = Counter()
    processed = 0
    processed_webp_sizes: list[int] = []
    abort_reason: str | None = None
    guard_bytes = 0
    guard_count = 0
    for record in completed_state.values():
        try:
            b = int(record.get("webp_bytes", 0) or 0)
        except (TypeError, ValueError):
            b = 0
        if b > 0:
            guard_bytes += b
            guard_count += 1

    projected_new_db_mb = (
        ESTIMATED_DB_BYTES_PER_ROW * EXPECTED_TOTAL_IMAGES / 1_000_000
    )
    total_projected_db_mb = args.base_db_mb + projected_new_db_mb
    if total_projected_db_mb > args.max_projected_db_mb:
        stop_event.set()
        abort_reason = (
            f"projected DB size {total_projected_db_mb:.1f} MB exceeds "
            f"{args.max_projected_db_mb:.0f} MB (base={args.base_db_mb:.1f} MB, "
            f"new table={projected_new_db_mb:.1f} MB)"
        )
        print(f"ABORT: {abort_reason}", file=sys.stderr)

    state_writer = StateWriter(None if args.dry_run else state_path)
    with state_writer, CsvLogWriter(log_path) as log:
        for file_name in sorted(pending_by_file):
            if stop_event.is_set():
                break
            file_matches = pending_by_file[file_name]
            valid_matches: list[dict[str, Any]] = []
            for match in file_matches:
                key = (match["file"], match["excel_row"])
                if key not in steles:
                    processed += 1
                    statuses["error_missing_steles_row"] += 1
                    log.write(match["file"], match["excel_row"], match["solda_id"], "error_missing_steles_row", "no steles_rows.csv entry")
                    print(
                        f"[error] {match['file']} row {match['excel_row']} "
                        f"({match['solda_id']}): error_missing_steles_row",
                        file=sys.stderr,
                    )
                    continue
                valid_matches.append(match)

            if not valid_matches:
                continue
            workbook_path = workbooks.get(file_name)
            if workbook_path is None:
                for match in valid_matches:
                    processed += 1
                    statuses["error_missing_workbook"] += 1
                    log.write(
                        match["file"],
                        match["excel_row"],
                        match["solda_id"],
                        "error_missing_workbook",
                        f"workbook {file_name} not found under {source_root}",
                    )
                    print(
                        f"[error] {match['file']} row {match['excel_row']}: workbook not found",
                        file=sys.stderr,
                    )
                continue

            print(f"Processing {file_name}: {len(valid_matches)} row(s)")
            try:
                workbook = load_workbook(workbook_path)
                if not workbook.worksheets:
                    raise RuntimeError("workbook has no worksheet")
                worksheet = workbook.worksheets[0]
            except Exception as exc:
                workbook = None
                worksheet = None
                message = sanitize_error(f"{type(exc).__name__}: {exc}")
                for match in valid_matches:
                    processed += 1
                    statuses["error_workbook_open"] += 1
                    log.write(match["file"], match["excel_row"], match["solda_id"], "error_workbook_open", message)
                    print(
                        f"[error] {match['file']} row {match['excel_row']}: cannot open workbook: {message}",
                        file=sys.stderr,
                    )

            if worksheet is not None:
                images_by_row: dict[int, list[Any]] = defaultdict(list)
                for image in getattr(worksheet, "_images", []):
                    try:
                        anchor_row = int(image.anchor._from.row) + 1
                    except Exception:
                        continue
                    images_by_row[anchor_row].append(image)

                tasks: list[dict[str, Any]] = []
                for match in valid_matches:
                    excel_row = match["excel_row"]
                    images = images_by_row.get(excel_row, [])
                    if not images:
                        processed += 1
                        statuses["error_missing_image"] += 1
                        log.write(
                            match["file"],
                            excel_row,
                            match["solda_id"],
                            "error_missing_image",
                            f"no readable image anchored at row {excel_row} (missing row or corrupted image)",
                        )
                        print(
                            f"[error] {match['file']} row {excel_row} ({match['solda_id']}): "
                            "no readable embedded image for row",
                            file=sys.stderr,
                        )
                        continue
                    if len(images) > 1:
                        processed += 1
                        statuses["error_multiple_images"] += 1
                        log.write(match["file"], excel_row, match["solda_id"], "error_multiple_images", f"{len(images)} images anchored at row {excel_row}")
                        print(
                            f"[error] {match['file']} row {excel_row} ({match['solda_id']}): "
                            f"{len(images)} embedded images for row",
                            file=sys.stderr,
                        )
                        continue
                    try:
                        raw = images[0]._data()
                    except Exception as exc:
                        processed += 1
                        statuses["error_image_read"] += 1
                        message = sanitize_error(f"{type(exc).__name__}: {exc}")
                        log.write(match["file"], excel_row, match["solda_id"], "error_image_read", message)
                        print(
                            f"[error] {match['file']} row {excel_row} ({match['solda_id']}): "
                            f"cannot read embedded image: {message}",
                            file=sys.stderr,
                        )
                        continue
                    if not isinstance(raw, (bytes, bytearray)) or len(raw) == 0:
                        processed += 1
                        statuses["error_empty_image"] += 1
                        log.write(match["file"], excel_row, match["solda_id"], "error_empty_image", "empty image bytes")
                        print(
                            f"[error] {match['file']} row {excel_row} ({match['solda_id']}): "
                            "empty embedded image",
                            file=sys.stderr,
                        )
                        continue
                    tasks.append(
                        {
                            "match": match,
                            "raw": bytes(raw),
                            "tomb_type": steles[(match["file"], excel_row)]["tomb_type"],
                        }
                    )
                workbook.close()

                if tasks:
                    with ThreadPoolExecutor(max_workers=args.workers) as executor:
                        future_to_task: dict[Any, dict[str, Any]] = {}
                        for task in tasks:
                            if stop_event.is_set():
                                break
                            future = executor.submit(
                                process_row,
                                client,
                                match=task["match"],
                                raw_image=task["raw"],
                                tomb_type=task["tomb_type"],
                                batch_name=args.batch_name,
                                dry_run=args.dry_run,
                                stop_event=stop_event,
                            )
                            future_to_task[future] = task
                        for future in as_completed(future_to_task):
                            try:
                                result = future.result()
                            except CancelledError:
                                continue
                            except Exception as exc:
                                task = future_to_task[future]
                                result = {
                                    "file": task["match"]["file"],
                                    "row": task["match"]["excel_row"],
                                    "soldier_id": task["match"]["solda_id"],
                                    "status": "error_internal",
                                    "error": sanitize_error(f"{type(exc).__name__}: {exc}"),
                                }
                            processed += 1
                            status = result["status"]
                            statuses[status] += 1
                            error_text = result.get("error", "")
                            log.write(
                                result["file"],
                                result["row"],
                                result["soldier_id"],
                                status,
                                error_text,
                            )
                            if status.startswith("error_"):
                                print(
                                    f"[error] {result['file']} row {result['row']} "
                                    f"({result['soldier_id']}): {status} - {error_text}",
                                    file=sys.stderr,
                                )
                            elif result.get("warning"):
                                print(
                                    f"[warn] {result['file']} row {result['row']} "
                                    f"({result['soldier_id']}): {result['warning']}"
                                )
                            if status in (
                                "inserted",
                                "skipped_existing",
                                "repaired_existing",
                                "verified_existing",
                            ):
                                record = {
                                    "file": result["file"],
                                    "row": result["row"],
                                    "soldier_id": result["soldier_id"],
                                    "storage_path": result.get("storage_path"),
                                    "tomb_type": result.get("tomb_type"),
                                    "webp_bytes": result.get("webp_bytes", 0),
                                    "import_batch": args.batch_name,
                                    "import_method": result.get("method", ""),
                                    "log_status": status,
                                    "warning": result.get("warning"),
                                    "status": "done",
                                    "completed_at": utc_now(),
                                }
                                if not args.dry_run:
                                    state_writer.append(record)
                                if int(result.get("webp_bytes", 0) or 0) > 0:
                                    size_value = int(result["webp_bytes"])
                                    processed_webp_sizes.append(size_value)
                                    guard_bytes += size_value
                                    guard_count += 1
                            elif status == "dry_run_ok":
                                size_value = int(result.get("webp_bytes", 0) or 0)
                                if size_value > 0:
                                    processed_webp_sizes.append(size_value)
                                    guard_bytes += size_value
                                    guard_count += 1

                            if not stop_event.is_set() and guard_count > 0:
                                avg = guard_bytes / guard_count
                                projected_storage_mb = (
                                    avg * EXPECTED_TOTAL_IMAGES / 1_000_000
                                )
                                if projected_storage_mb > args.max_projected_storage_mb:
                                    abort_reason = (
                                        f"projected storage for {EXPECTED_TOTAL_IMAGES} images "
                                        f"({projected_storage_mb:.1f} MB, avg {avg:.1f} B) exceeds "
                                        f"{args.max_projected_storage_mb:.0f} MB"
                                    )
                                    stop_event.set()
                                    print(f"ABORT: {abort_reason}", file=sys.stderr)
                        if stop_event.is_set():
                            for future in future_to_task:
                                future.cancel()

            if stop_event.is_set():
                break

    # Summary
    errors = sum(count for status, count in statuses.items() if status.startswith("error_"))
    summary_webp = summarize_webp_sizes(processed_webp_sizes)
    if not args.dry_run and completed_state:
        # Report cumulative state sizes for projections between chunks, while
        # keeping this run's min/max and count visible in processed_webp_sizes.
        state_sizes = [
            int(record.get("webp_bytes", 0) or 0)
            for record in completed_state.values()
            if int(record.get("webp_bytes", 0) or 0) > 0
        ]
        if state_sizes and not processed_webp_sizes:
            summary_webp = summarize_webp_sizes(state_sizes)

    summary = {
        "batch_name": args.batch_name,
        "mode": mode,
        "generated_at": utc_now(),
        "selected": len(selected),
        "skipped_from_state": skipped_state,
        "pending": len(pending),
        "processed": processed,
        "statuses": dict(sorted(statuses.items())),
        "errors": errors,
        "aborted": bool(abort_reason),
        "abort_reason": abort_reason,
        "webp": {
            **summary_webp,
            "projected_total_mb": format_mb(
                (guard_bytes / guard_count if guard_count else 0) * EXPECTED_TOTAL_IMAGES
            ),
            "cumulative_state_bytes": guard_bytes,
            "cumulative_state_count": guard_count,
        },
        "db_projection": {
            "measured_or_estimated_rows": guard_count,
            "estimated_bytes_per_row": ESTIMATED_DB_BYTES_PER_ROW,
            "projected_new_table_mb": round(projected_new_db_mb, 2),
            "base_db_mb": args.base_db_mb,
            "projected_total_db_mb": round(total_projected_db_mb, 2),
        },
        "log_file": str(log_path),
        "state_file": None if args.dry_run else str(state_path),
        "output_dir": str(output_dir),
    }
    write_json_atomic(summary_path, summary)
    print("\n=== Import summary ===")
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"Log: {log_path}")
    if not args.dry_run:
        print(f"State: {state_path}")
    print(f"Summary: {summary_path}")
    if abort_reason:
        return 2
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
