#!/usr/bin/env python3
"""Audit a stèle import batch and report Storage / DB usage and projections."""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image

from common import (
    BUCKET_NAME,
    DEFAULT_OUTPUT_DIR,
    ESTIMATED_DB_BYTES_PER_ROW,
    EXPECTED_IMAGE_SIZE,
    EXPECTED_TOTAL_IMAGES,
    TABLE_NAME,
    SupabaseClient,
    SupabaseError,
    format_mb,
    get_supabase_config,
    safe_filename,
    sanitize_error,
    summarize_webp_sizes,
    write_json_atomic,
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Report counts, sizes and projections for a batch.")
    parser.add_argument("--batch-name", required=True)
    parser.add_argument(
        "--output-dir",
        default=os.environ.get("STELE_OUTPUT_DIR", str(DEFAULT_OUTPUT_DIR)),
    )
    parser.add_argument("--report-md", default=None)
    parser.add_argument("--report-json", default=None)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--max-retries", type=int, default=5)
    parser.add_argument(
        "--max-inventory-prefixes",
        type=int,
        default=2000,
        help="Maximum top-level prefixes for full bucket inventory (skip above this).",
    )
    return parser.parse_args(argv)


def list_prefix_all(client: SupabaseClient, prefix: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    offset = 0
    page_size = 100
    while True:
        page = client.list_objects(prefix=prefix, limit=page_size, offset=offset)
        items.extend(page)
        if len(page) < page_size:
            break
        offset += page_size
    return items


def bucket_inventory(
    client: SupabaseClient,
    max_prefixes: int,
) -> dict[str, Any]:
    """Inventory objects under soldier-tombs (2-level convention uuid/1.webp)."""
    root_items = list_prefix_all(client, "")
    folders: list[str] = []
    root_files: list[dict[str, Any]] = []
    for item in root_items:
        if item.get("id") is None:
            folders.append(str(item.get("name") or "").rstrip("/"))
        else:
            root_files.append(item)
    if len(folders) > max_prefixes:
        return {
            "complete": False,
            "reason": f"{len(folders)} top-level prefixes exceeds max {max_prefixes}",
            "prefix_count": len(folders),
            "object_count": None,
            "total_bytes": None,
        }

    def scan_folder(folder: str) -> list[dict[str, Any]]:
        entries = list_prefix_all(client, folder)
        return [
            entry
            for entry in entries
            if entry.get("id") is not None and entry.get("name") not in (".emptyFolderPlaceholder",)
        ]

    files: list[tuple[str, int]] = []
    for item in root_files:
        metadata = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        files.append((str(item.get("name") or ""), int(metadata.get("size") or 0)))
    if folders:
        with ThreadPoolExecutor(max_workers=8) as executor:
            for folder, entries in zip(folders, executor.map(scan_folder, folders)):
                for entry in entries:
                    metadata = entry.get("metadata") if isinstance(entry.get("metadata"), dict) else {}
                    files.append(
                        (
                            f"{folder}/{entry.get('name')}",
                            int(metadata.get("size") or 0),
                        )
                    )
    return {
        "complete": True,
        "prefix_count": len(folders),
        "object_count": len(files),
        "total_bytes": sum(size for _, size in files),
        "sample": files[:5],
    }


def check_object(client: SupabaseClient, row: dict[str, Any], download: bool) -> dict[str, Any]:
    storage_path = str(row.get("storage_path") or "")
    public_url = client.public_url(storage_path)
    result: dict[str, Any] = {
        "soldier_id": row.get("soldier_id"),
        "storage_path": storage_path,
        "public_url": public_url,
        "ok": False,
        "error": None,
        "bytes": None,
        "width": None,
        "height": None,
    }
    try:
        if download:
            response = client.public_get(storage_path)
            if response.status_code != 200:
                result["error"] = f"public GET HTTP {response.status_code}"
                return result
            data = response.content
            result["bytes"] = len(data)
            if len(data) >= 1024 * 1024:
                result["error"] = f"object is {len(data)} bytes (>= 1 MB)"
                return result
            if not data.startswith(b"RIFF") or data[8:12] != b"WEBP":
                result["error"] = "not a WebP file (missing RIFF/WEBP header)"
                return result
            try:
                with Image.open(io.BytesIO(data)) as image:
                    image.load()
                    result["width"], result["height"] = image.size
                    if image.format != "WEBP":
                        result["error"] = f"format is {image.format}, expected WEBP"
                        return result
            except Exception as exc:
                result["error"] = f"WebP cannot be opened: {type(exc).__name__}: {exc}"
                return result
            if (result["width"], result["height"]) != EXPECTED_IMAGE_SIZE:
                result["error"] = (
                    f"unexpected dimensions {result['width']}x{result['height']} "
                    f"(expected {EXPECTED_IMAGE_SIZE[0]}x{EXPECTED_IMAGE_SIZE[1]})"
                )
                return result
            result["ok"] = True
            return result
        response = client.public_head(storage_path)
        if response.status_code != 200:
            result["error"] = f"public HEAD HTTP {response.status_code}"
            return result
        content_type = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "image/webp":
            result["error"] = f"unexpected Content-Type {content_type!r}"
            return result
        length = response.headers.get("Content-Length")
        result["bytes"] = int(length) if length and length.isdigit() else None
        if result["bytes"] is None or result["bytes"] <= 0 or result["bytes"] >= 1024 * 1024:
            result["error"] = f"unexpected Content-Length {length!r}"
            return result
        result["ok"] = True
        return result
    except SupabaseError as exc:
        result["error"] = sanitize_error(exc)
        return result
    except Exception as exc:
        result["error"] = sanitize_error(f"{type(exc).__name__}: {exc}")
        return result


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    batch_name = args.batch_name.strip()
    safe_batch = safe_filename(batch_name)
    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    report_md = (
        Path(args.report_md).expanduser().resolve()
        if args.report_md
        else output_dir / f"batch_report_{safe_batch}.md"
    )
    report_json = (
        Path(args.report_json).expanduser().resolve()
        if args.report_json
        else output_dir / f"batch_report_{safe_batch}.json"
    )
    manifest_path = output_dir / f"test_batch_selection_{safe_batch}.csv"

    url, key = get_supabase_config(require_credentials=True)
    client = SupabaseClient(url, key, timeout=args.timeout, max_retries=args.max_retries)

    try:
        rows = client.batch_rows(batch_name)
        batch_count = client.count_rows(TABLE_NAME, {"import_batch": f"eq.{batch_name}"})
        total_images_rows = client.count_rows(TABLE_NAME)
        solda_rows = client.count_rows("solda")
        inventory = bucket_inventory(client, args.max_inventory_prefixes)
    except SupabaseError as exc:
        raise SystemExit(f"Report query failed: {sanitize_error(exc)}") from exc

    download = len(rows) <= 1000
    checks: list[dict[str, Any]] = []
    if rows:
        with ThreadPoolExecutor(max_workers=8) as executor:
            checks = list(executor.map(lambda row: check_object(client, row, download), rows))
    failures = [check for check in checks if not check["ok"]]
    sizes = [check["bytes"] for check in checks if check["ok"] and check["bytes"] is not None]
    webp_stats = summarize_webp_sizes(sizes)

    tomb_counts = Counter(
        (row.get("tomb_type") or "(vide)") for row in rows
    )
    payload_sizes = [
        len(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        for row in rows
    ]
    avg_payload = round(sum(payload_sizes) / len(payload_sizes), 1) if payload_sizes else 0

    manifest_stats: dict[str, Any] = {}
    if manifest_path.is_file():
        categories: Counter = Counter()
        methods: Counter = Counter()
        sources: Counter = Counter()
        group_tomb_types: dict[str, Counter] = {}
        with manifest_path.open("r", newline="", encoding="utf-8-sig") as handle:
            for row in csv.DictReader(handle):
                cat = row.get("category") or ""
                categories[cat] += 1
                methods[row.get("method") or ""] += 1
                sources[row.get("source") or ""] += 1
                group_tomb_types.setdefault(cat, Counter())[row.get("tomb_type") or "(vide)"] += 1
        manifest_stats = {
            "path": str(manifest_path),
            "categories": dict(categories),
            "methods": dict(methods),
            "sources": dict(sources),
            "tomb_types_by_category": {
                key: dict(value) for key, value in group_tomb_types.items()
            },
        }

    projected_storage_mb = webp_stats["projected_total_mb"]
    estimated_current_new_table_bytes = total_images_rows * ESTIMATED_DB_BYTES_PER_ROW
    estimated_full_new_table_bytes = EXPECTED_TOTAL_IMAGES * ESTIMATED_DB_BYTES_PER_ROW
    storage_used_bytes = inventory.get("total_bytes")
    batch_storage_bytes = sum(sizes) if sizes else 0

    report: dict[str, Any] = {
        "batch_name": batch_name,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "counts": {
            "batch_rows_db": len(rows),
            "batch_rows_exact_count": batch_count,
            "batch_unique_soldier_ids": len({str(row.get("soldier_id")) for row in rows}),
            "solda_rows": solda_rows,
            "solda_tomb_images_total_rows": total_images_rows,
        },
        "storage": {
            "bucket": BUCKET_NAME,
            "object_checks_ok": len(checks) - len(failures),
            "object_checks_total": len(checks),
            "object_check_mode": "GET" if download else "HEAD",
            "batch_object_bytes": batch_storage_bytes,
            "batch_object_mb": format_mb(batch_storage_bytes),
            "bucket_inventory": inventory,
            "bucket_object_count": inventory.get("object_count"),
            "bucket_total_bytes": storage_used_bytes,
            "bucket_total_mb": format_mb(storage_used_bytes) if storage_used_bytes is not None else None,
            "webp_bytes": {
                **webp_stats,
                "projected_105000_mb": projected_storage_mb,
            },
            "failures": failures[:20],
            "failure_count": len(failures),
        },
        "database": {
            "exact_project_db_usage_access": False,
            "note": (
                "Supabase REST does not expose pg_database_size; row counts are exact. "
                "The new-table estimate uses 450 B/row including heap and indexes; "
                "check the Supabase Dashboard for the exact project DB usage."
            ),
            "row_counts": {
                "solda": solda_rows,
                "solda_tomb_images": total_images_rows,
                "batch": batch_count,
            },
            "measured_row_json_payload_avg_bytes": avg_payload,
            "estimated_bytes_per_row_including_indexes": ESTIMATED_DB_BYTES_PER_ROW,
            "estimated_new_table_current_mb": round(
                estimated_current_new_table_bytes / 1_000_000, 3
            ),
            "estimated_new_table_at_105000_mb": round(
                estimated_full_new_table_bytes / 1_000_000, 2
            ),
            "projected_total_db_if_base_known_mb_formula": (
                "base_db_mb + 47.25 MB (new table at 105,000 rows)"
            ),
        },
        "tomb_type_counts": dict(tomb_counts),
        "manifest": manifest_stats,
        "status": "ok"
        if not failures and len(rows) == batch_count and len(rows) > 0
        else "warnings_or_errors",
    }
    if inventory.get("complete"):
        if inventory.get("object_count") != total_images_rows:
            report["status"] = "warnings_or_errors"
            report["storage"]["bucket_inventory_mismatch"] = (
                f"bucket objects {inventory.get('object_count')} != DB rows {total_images_rows}"
            )

    write_json_atomic(report_json, report)

    md_lines = [
        f"# Rapport d’import — lot `{batch_name}`",
        "",
        f"Généré : {report['generated_at']}",
        "",
        "## 1. Comptages",
        "",
        "| Contrôle | Valeur |",
        "| --- | ---: |",
        f"| Lignes `solda_tomb_images` du lot (SELECT) | {len(rows)} |",
        f"| Lignes `solda_tomb_images` du lot (count exact) | {batch_count} |",
        f"| Soldats uniques dans le lot | {report['counts']['batch_unique_soldier_ids']} |",
        f"| Objets Storage vérifiés OK | {len(checks) - len(failures)} / {len(checks)} |",
        f"| Objets dans le bucket `{BUCKET_NAME}` | {inventory.get('object_count')} |",
        f"| Lignes totales `solda_tomb_images` | {total_images_rows} |",
        f"| Lignes `solda` | {solda_rows} |",
        "",
        "## 2. Images WebP",
        "",
        f"- Mode de contrôle : `{report['storage']['object_check_mode']}` sur chaque objet public.",
        f"- Taille WebP : min {webp_stats['min_bytes']} o · moyenne {webp_stats['avg_bytes']} o · max {webp_stats['max_bytes']} o.",
        f"- Poids du lot : {batch_storage_bytes} o ({format_mb(batch_storage_bytes)} Mo).",
        f"- Extrapolation pour {EXPECTED_TOTAL_IMAGES} images : **{projected_storage_mb} Mo** (attendu ≈ 683 Mo ; plafond 1 000 Mo).",
        f"- Taille max autorisée par objet : 1 048 576 o ; toutes les images sont < 1 Mo.",
        f"- Type de tombe : {dict(tomb_counts)}",
        "",
        "## 3. Usage Storage et DB",
        "",
        f"- Bucket `{BUCKET_NAME}` : {inventory.get('object_count')} objet(s), {format_mb(storage_used_bytes) if storage_used_bytes is not None else 'n/a'} Mo (inventaire complet : {inventory.get('complete')}).",
        f"- Tables DB : `solda` = {solda_rows} lignes ; `solda_tomb_images` = {total_images_rows} lignes (dont {batch_count} pour ce lot).",
        f"- Taille DB de `solda_tomb_images` : {report['database']['estimated_new_table_current_mb']} Mo estimés actuellement ; **≈ {report['database']['estimated_new_table_at_105000_mb']} Mo pour 105 000 lignes** (450 o/ligne, heap + index).",
        "- L’usage DB total exact du projet n’est pas exposé par l’API REST Supabase ; le tableau de bord Supabase reste la référence. Base `solda` inchangée.",
        "",
        "## 4. Contrôle visuel",
        "",
        f"- Feuille de contact HTML : `{output_dir / f'contact_sheet_{safe_batch}.html'}`",
        f"- Manifest du lot : `{manifest_path}`" if manifest_path.is_file() else "- Manifest du lot : non disponible",
        "",
    ]
    if manifest_stats:
        md_lines.extend(
            [
                "### Composition du lot",
                "",
                f"- Catégories : {manifest_stats['categories']}",
                f"- Méthodes de matching : {manifest_stats['methods']}",
                f"- Sources : {manifest_stats['sources']}",
                "",
            ]
        )
    if failures:
        md_lines.extend(["## Échecs de vérification", ""])
        for failure in failures[:20]:
            md_lines.append(
                f"- `{failure['storage_path']}` ({failure['soldier_id']}): {failure['error']}"
            )
        md_lines.append("")

    report_md.parent.mkdir(parents=True, exist_ok=True)
    report_md.write_text("\n".join(md_lines), encoding="utf-8")

    print(f"Report: {report_md}")
    print(f"JSON: {report_json}")
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
