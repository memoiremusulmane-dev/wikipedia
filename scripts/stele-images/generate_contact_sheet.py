#!/usr/bin/env python3
"""Generate an HTML contact sheet for visual verification of a batch.

Shows each soldier's name/date (from public.solda) next to the public Storage
URL of the generated stele illustration.
"""
from __future__ import annotations

import argparse
import csv
import html
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from common import (
    DEFAULT_OUTPUT_DIR,
    SupabaseClient,
    SupabaseError,
    get_supabase_config,
    safe_filename,
    sanitize_error,
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Generate an HTML contact sheet for an import batch.")
    parser.add_argument("--batch-name", required=True)
    parser.add_argument(
        "--output-dir",
        default=os.environ.get("STELE_OUTPUT_DIR", str(DEFAULT_OUTPUT_DIR)),
    )
    parser.add_argument("--output", default=None, help="Output HTML path.")
    parser.add_argument(
        "--manifest",
        default=None,
        help="Optional selection manifest CSV (category/method/source info).",
    )
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--max-retries", type=int, default=5)
    return parser.parse_args(argv)


def fetch_batch_with_solda(client: SupabaseClient, batch_name: str) -> list[dict]:
    rows: list[dict] = []
    page_size = 500
    offset = 0
    select = (
        "id,soldier_id,storage_path,tomb_type,position,source_file,source_row,import_batch,"
        "solda(id,nom,prenom,date_deces,conflit)"
    )
    while True:
        response = client.select_rows(
            "solda_tomb_images",
            {
                "select": select,
                "import_batch": f"eq.{batch_name}",
                "order": "source_file.asc,source_row.asc",
                "limit": str(page_size),
                "offset": str(offset),
            },
        )
        client.ensure_ok(response, f"fetch contact sheet rows for {batch_name!r}")
        page = response.json()
        if not isinstance(page, list):
            raise SupabaseError("Unexpected contact sheet select response")
        rows.extend(page)
        if len(page) < page_size:
            break
        offset += page_size
    return rows


def load_manifest(path: Path | None) -> dict[tuple[str, int], dict[str, str]]:
    result: dict[tuple[str, int], dict[str, str]] = {}
    if path is None or not path.is_file():
        return result
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        for row in csv.DictReader(handle):
            try:
                key = (row.get("file", ""), int(row.get("excel_row", "")))
            except ValueError:
                continue
            result[key] = row
    return result


def soldier_name(soldier: dict) -> str:
    parts = [
        str(soldier.get("nom") or "").strip(),
        str(soldier.get("prenom") or "").strip(),
    ]
    parts = [p for p in parts if p]
    return " ".join(parts) if parts else "Nom inconnu"


def format_date(value: str | None) -> str:
    if not value:
        return "Date de décès inconnue"
    parts = value.split("-")
    if len(parts) == 3 and all(p.isdigit() for p in parts):
        return f"{parts[2]}/{parts[1]}/{parts[0]}"
    return value


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    batch_name = args.batch_name.strip()
    output_dir = Path(args.output_dir).expanduser().resolve()
    output_path = (
        Path(args.output).expanduser().resolve()
        if args.output
        else output_dir / f"contact_sheet_{safe_filename(batch_name)}.html"
    )
    manifest_path = (
        Path(args.manifest).expanduser().resolve()
        if args.manifest
        else output_dir / f"test_batch_selection_{safe_filename(batch_name)}.csv"
    )
    manifest = load_manifest(manifest_path)

    url, key = get_supabase_config(require_credentials=True)
    client = SupabaseClient(url, key, timeout=args.timeout, max_retries=args.max_retries)
    try:
        rows = fetch_batch_with_solda(client, batch_name)
    except SupabaseError as exc:
        raise SystemExit(f"Cannot fetch batch: {sanitize_error(exc)}") from exc
    if not rows:
        raise SystemExit(f"No solda_tomb_images rows found for batch {batch_name!r}")

    rows.sort(key=lambda row: (str(row.get("source_file") or ""), int(row.get("source_row") or 0)))

    cards: list[str] = []
    for index, row in enumerate(rows, start=1):
        soldier = row.get("solda")
        if isinstance(soldier, list):
            soldier = soldier[0] if soldier else {}
        soldier = soldier or {}
        name = soldier_name(soldier)
        date_value = format_date(soldier.get("date_deces"))
        conflit = soldier.get("conflit") or ""
        storage_path = str(row.get("storage_path") or "")
        public_url = client.public_url(storage_path)
        tomb_type = row.get("tomb_type")
        manifest_row = manifest.get(
            (str(row.get("source_file") or ""), int(row.get("source_row") or 0)), {}
        )
        category = manifest_row.get("category") or ""
        method = manifest_row.get("method") or ""
        source_name = " ".join(
            p for p in [manifest_row.get("nom", "").strip(), manifest_row.get("prenom", "").strip()] if p
        )
        tags = []
        if category:
            tags.append(f'<span class="tag">{html.escape(category)}</span>')
        if method:
            tags.append(f'<span class="tag">{html.escape(method)}</span>')
        if tomb_type:
            tags.append(f'<span class="tag">{html.escape(str(tomb_type))}</span>')
        else:
            tags.append('<span class="tag muted">sans type de tombe</span>')
        source_line = ""
        if source_name:
            source_line = f'<div class="meta"><span>Nom sur la stèle (source)</span><strong>{html.escape(source_name)}</strong></div>'
        cards.append(
            f"""
      <article class="card" data-soldier-id="{html.escape(str(row.get('soldier_id') or ''))}">
        <div class="card-head">
          <span class="index">#{index}</span>
          <div class="tags">{''.join(tags)}</div>
        </div>
        <div class="visual">
          <a href="{html.escape(public_url)}" target="_blank" rel="noopener noreferrer">
            <img src="{html.escape(public_url)}" width="246" height="300"
                 alt="Illustration de la stèle de {html.escape(name)}" loading="lazy">
          </a>
        </div>
        <div class="soldier">
          <h2>{html.escape(name)}</h2>
          <div class="meta"><span>Date de décès</span><strong>{html.escape(date_value)}</strong></div>
          <div class="meta"><span>Conflit</span><strong>{html.escape(str(conflit))}</strong></div>
          <div class="meta"><span>Type de tombe</span><strong>{html.escape(str(tomb_type or '—'))}</strong></div>
          {source_line}
          <div class="meta"><span>Source</span><strong>{html.escape(str(row.get('source_file') or ''))} · ligne {html.escape(str(row.get('source_row') or ''))}</strong></div>
          <div class="meta"><span>Lot</span><strong>{html.escape(str(row.get('import_batch') or ''))}</strong></div>
        </div>
        <div class="url">
          <span>URL publique</span>
          <a href="{html.escape(public_url)}" target="_blank" rel="noopener noreferrer">{html.escape(public_url)}</a>
        </div>
      </article>"""
        )

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    document = f"""<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Stèle commémorative (illustration) — contrôle visuel · {html.escape(batch_name)}</title>
  <style>
    :root {{ color-scheme: light; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; padding: 24px; background: #f5f6f8; color: #1f2937;
           font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }}
    header {{ max-width: 1240px; margin: 0 auto 24px; background: #fff; border: 1px solid #e5e7eb;
             border-radius: 16px; padding: 20px 24px; box-shadow: 0 1px 2px rgba(0,0,0,.04); }}
    h1 {{ margin: 0 0 8px; font-size: 24px; }}
    header p {{ margin: 6px 0; color: #4b5563; line-height: 1.5; }}
    header .pill {{ display: inline-block; padding: 4px 10px; border-radius: 999px; background: #eef2ff;
                   color: #3730a3; font-size: 13px; font-weight: 600; margin-right: 6px; }}
    main {{ max-width: 1240px; margin: 0 auto; display: grid; gap: 18px;
           grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); }}
    .card {{ background: #fff; border: 1px solid #e5e7eb; border-radius: 14px; padding: 16px;
            box-shadow: 0 1px 2px rgba(0,0,0,.04); display: grid; grid-template-columns: 180px 1fr; gap: 14px; }}
    .card-head {{ grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 8px; }}
    .index {{ font-weight: 700; color: #6b7280; font-size: 13px; }}
    .tags {{ display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }}
    .tag {{ font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 999px;
           background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }}
    .tag.muted {{ background: #f3f4f6; color: #4b5563; border-color: #e5e7eb; }}
    .visual img {{ display: block; width: 100%; max-width: 246px; height: auto; border-radius: 8px;
                  border: 1px solid #e5e7eb; background: #fff; }}
    .soldier h2 {{ margin: 0 0 10px; font-size: 18px; line-height: 1.25; overflow-wrap: anywhere; }}
    .meta {{ display: grid; grid-template-columns: 105px 1fr; gap: 6px; font-size: 13px; padding: 2px 0; }}
    .meta span {{ color: #6b7280; }}
    .meta strong {{ font-weight: 600; overflow-wrap: anywhere; }}
    .url {{ grid-column: 1 / -1; border-top: 1px solid #f3f4f6; padding-top: 10px; font-size: 11px;
           color: #6b7280; overflow-wrap: anywhere; }}
    .url a {{ color: #4338ca; }}
    @media (max-width: 560px) {{
      body {{ padding: 12px; }}
      main {{ grid-template-columns: 1fr; }}
      .card {{ grid-template-columns: 1fr; }}
      .visual img {{ margin: 0 auto; }}
    }}
  </style>
</head>
<body>
  <header>
    <h1>Stèle commémorative (illustration) — contrôle visuel du lot</h1>
    <p>
      <span class="pill">Lot : {html.escape(batch_name)}</span>
      <span class="pill">{len(rows)} fiche(s)</span>
      <span class="pill">Généré le {html.escape(generated_at)}</span>
    </p>
    <p>
      Ces images sont des <strong>illustrations générées</strong> (et non des clichés réels).
      Pour chaque fiche : nom et date de décès issus de <code>solda</code>, à comparer avec le nom
      imprimé sur l’image et l’URL publique Supabase.
    </p>
  </header>
  <main>
    {''.join(cards)}
  </main>
</body>
</html>
"""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(document, encoding="utf-8")
    print(f"Contact sheet generated: {output_path}")
    print(f"Rows: {len(rows)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
