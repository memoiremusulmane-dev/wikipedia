#!/usr/bin/env python3
"""Rollback one import_batch: delete its storage objects then its DB rows.

Only run this when explicitly requested. Requires --batch-name.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from common import (
    DEFAULT_OUTPUT_DIR,
    TABLE_NAME,
    SupabaseClient,
    SupabaseError,
    get_supabase_config,
    safe_filename,
    sanitize_error,
    write_json_atomic,
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Delete all solda_tomb_images rows and storage objects for one import_batch."
    )
    parser.add_argument("--batch-name", required=True, help="import_batch value to roll back.")
    parser.add_argument(
        "--output-dir",
        default=os.environ.get("STELE_OUTPUT_DIR", str(DEFAULT_OUTPUT_DIR)),
        help="Directory containing state/logs and receiving rollback_log.csv.",
    )
    parser.add_argument("--state-file", default=None, help="Optional state file to archive after success.")
    parser.add_argument("--dry-run", action="store_true", help="Only show what would be deleted.")
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--max-retries", type=int, default=5)
    parser.add_argument("--batch-size", type=int, default=100, help="Storage prefixes per delete request.")
    return parser.parse_args(argv)


def chunked(items: list[str], size: int):
    for index in range(0, len(items), size):
        yield items[index : index + size]


def delete_objects_with_fallback(
    client: SupabaseClient,
    paths: list[str],
    batch_size: int,
) -> list[tuple[str, str]]:
    """Delete storage objects; returns list of (path, error) failures."""
    failures: list[tuple[str, str]] = []
    for chunk in chunked(paths, max(1, batch_size)):
        try:
            response = client.delete_objects(chunk)
            if 200 <= response.status_code < 300:
                continue
            if response.status_code == 404:
                # Treat missing objects as already deleted.
                continue
            detail = client._error_detail(response)
            raise SupabaseError(
                f"bulk delete HTTP {response.status_code}: {detail}",
                status_code=response.status_code,
                detail=detail,
            )
        except SupabaseError as bulk_error:
            # Fall back to per-object deletes so one missing/invalid path does not
            # block the rest of the batch.
            for path in chunk:
                try:
                    single = client.delete_objects([path])
                    if 200 <= single.status_code < 300 or single.status_code == 404:
                        continue
                    raise SupabaseError(
                        f"delete HTTP {single.status_code}: {client._error_detail(single)}",
                        status_code=single.status_code,
                    )
                except SupabaseError as exc:
                    failures.append((path, sanitize_error(exc)))
            if len(chunk) > 1:
                # Record bulk error only if the per-object fallback also failed.
                if any(path in chunk for path, _ in failures):
                    print(
                        f"[rollback] bulk delete failed ({sanitize_error(bulk_error)}); "
                        "used per-object fallback",
                        file=sys.stderr,
                    )
    return failures


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    batch_name = args.batch_name.strip()
    if not batch_name:
        raise SystemExit("--batch-name must not be empty")

    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    safe_batch = safe_filename(batch_name)
    log_path = output_dir / "rollback_log.csv"
    summary_path = output_dir / f"rollback_summary_{safe_batch}.json"

    url, key = get_supabase_config(require_credentials=True)
    client = SupabaseClient(url, key, timeout=args.timeout, max_retries=args.max_retries)

    try:
        rows = client.batch_rows(batch_name)
    except SupabaseError as exc:
        raise SystemExit(f"Cannot fetch batch rows: {sanitize_error(exc)}") from exc

    rows_count = len(rows)
    paths: list[str] = []
    seen_paths: set[str] = set()
    for row in rows:
        path = str(row.get("storage_path") or "").strip()
        if path and path not in seen_paths:
            seen_paths.add(path)
            paths.append(path)

    print(
        f"Rollback target batch {batch_name!r}: {rows_count} DB row(s), "
        f"{len(paths)} unique storage object(s)."
    )
    if rows_count == 0:
        summary = {
            "batch_name": batch_name,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dry_run": bool(args.dry_run),
            "db_rows": 0,
            "storage_objects": 0,
            "deleted_db_rows": 0,
            "storage_failures": 0,
            "status": "nothing_to_rollback",
        }
        write_json_atomic(summary_path, summary)
        print("No rows found for this batch; nothing to do.")
        print(f"Summary: {summary_path}")
        return 0

    if args.dry_run:
        for row in rows[:5]:
            print(
                f"  would delete row {row.get('id')} soldier={row.get('soldier_id')} "
                f"path={row.get('storage_path')}"
            )
        if rows_count > 5:
            print(f"  ... and {rows_count - 5} more row(s)")
        summary = {
            "batch_name": batch_name,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dry_run": True,
            "db_rows": rows_count,
            "storage_objects": len(paths),
            "status": "dry_run",
        }
        write_json_atomic(summary_path, summary)
        print(f"Dry-run only: no DB rows or storage objects were deleted. Summary: {summary_path}")
        return 0

    log_needs_header = not log_path.exists() or log_path.stat().st_size == 0
    log_handle = log_path.open("a", newline="", encoding="utf-8")
    log_writer = csv.writer(log_handle)
    if log_needs_header:
        log_writer.writerow(["batch", "row_id", "soldier_id", "storage_path", "status", "error"])
        log_handle.flush()

    failures = delete_objects_with_fallback(client, paths, args.batch_size)
    for path, error in failures:
        log_writer.writerow([batch_name, "", "", path, "error_storage_delete", error])
    log_handle.flush()

    if failures:
        for path, error in failures[:20]:
            print(f"[rollback][error] {path}: {error}", file=sys.stderr)
        if len(failures) > 20:
            print(f"[rollback][error] ... {len(failures) - 20} more", file=sys.stderr)
        summary = {
            "batch_name": batch_name,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dry_run": False,
            "db_rows": rows_count,
            "storage_objects": len(paths),
            "storage_failures": len(failures),
            "deleted_db_rows": 0,
            "status": "failed_storage_delete",
            "message": "DB rows were kept so the rollback can be retried safely.",
        }
        write_json_atomic(summary_path, summary)
        log_handle.close()
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        print(f"Summary: {summary_path}")
        return 1

    for row in rows:
        log_writer.writerow(
            [
                batch_name,
                row.get("id", ""),
                row.get("soldier_id", ""),
                row.get("storage_path", ""),
                "storage_deleted",
                "",
            ]
        )
    log_handle.flush()

    try:
        client.delete_batch_rows(batch_name)
        remaining = client.count_rows(TABLE_NAME, {"import_batch": f"eq.{batch_name}"})
    except SupabaseError as exc:
        summary = {
            "batch_name": batch_name,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dry_run": False,
            "db_rows": rows_count,
            "storage_objects": len(paths),
            "storage_failures": 0,
            "deleted_db_rows": 0,
            "status": "failed_db_delete",
            "error": sanitize_error(exc),
        }
        write_json_atomic(summary_path, summary)
        log_handle.close()
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        print(f"Summary: {summary_path}")
        return 1

    for row in rows:
        log_writer.writerow(
            [
                batch_name,
                row.get("id", ""),
                row.get("soldier_id", ""),
                row.get("storage_path", ""),
                "db_row_deleted",
                "",
            ]
        )
    log_handle.close()

    if remaining != 0:
        summary = {
            "batch_name": batch_name,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dry_run": False,
            "db_rows": rows_count,
            "storage_objects": len(paths),
            "storage_failures": 0,
            "deleted_db_rows": rows_count - remaining,
            "remaining_db_rows": remaining,
            "status": "failed_db_verification",
        }
        write_json_atomic(summary_path, summary)
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        print(f"Summary: {summary_path}")
        return 1

    # Archive the state file so a future re-import of the same batch name does
    # not skip every row as already done.
    state_path = (
        Path(args.state_file).expanduser().resolve()
        if args.state_file
        else output_dir / f"import_state_{safe_batch}.jsonl"
    )
    archived_state = None
    if state_path.is_file():
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        archived = state_path.with_name(state_path.name + f".rolledback-{timestamp}")
        state_path.replace(archived)
        archived_state = str(archived)

    summary = {
        "batch_name": batch_name,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dry_run": False,
        "db_rows": rows_count,
        "storage_objects": len(paths),
        "storage_failures": 0,
        "deleted_storage_objects": len(paths),
        "deleted_db_rows": rows_count,
        "remaining_db_rows": 0,
        "state_archived_to": archived_state,
        "status": "rolled_back",
        "log_file": str(log_path),
    }
    write_json_atomic(summary_path, summary)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    print(f"Log: {log_path}")
    print(f"Summary: {summary_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
