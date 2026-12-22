#!/usr/bin/env python3
"""Shared helpers for the stèle illustration import scripts.

Never logs or prints the Supabase service-role key. Credentials are read from
environment variables (optionally populated from a git-ignored ``.env`` file).
"""
from __future__ import annotations

import csv
import io
import json
import os
import random
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import quote

import requests
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT_DIR = REPO_ROOT / ".stele-import"

BUCKET_NAME = "soldier-tombs"
TABLE_NAME = "solda_tomb_images"
EXPECTED_IMAGE_SIZE = (246, 300)
WEBP_QUALITY = 80
WEBP_METHOD = 6
MAX_OBJECT_BYTES = 1024 * 1024
EXPECTED_TOTAL_IMAGES = 105_000

# Conservative estimate for one public.solda_tomb_images row including its
# primary key and two unique indexes (heap + index overhead).
ESTIMATED_DB_BYTES_PER_ROW = 450

RETRY_STATUSES = {408, 429, 500, 502, 503, 504}

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


class SupabaseError(RuntimeError):
    """Sanitized Supabase/HTTP error (never contains credentials)."""

    def __init__(self, message: str, status_code: int | None = None, detail: str | None = None):
        self.status_code = status_code
        self.detail = detail
        super().__init__(message)


class ImageValidationError(ValueError):
    """Raised when an embedded image cannot be validated/converted."""


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return values
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        values[key] = value
    return values


def load_env_files() -> None:
    """Load local env files without overriding variables already in the shell."""
    candidates = [
        REPO_ROOT / ".env",
        REPO_ROOT / ".env.local",
        Path(__file__).resolve().parent / ".env",
    ]
    for path in candidates:
        for key, value in parse_env_file(path).items():
            os.environ.setdefault(key, value)


def get_supabase_config(require_credentials: bool = True) -> tuple[str, str]:
    load_env_files()
    url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or ""
    ).strip().rstrip("/")
    key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    if require_credentials and (not url or not key):
        raise SystemExit(
            "Missing credentials: set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and "
            "SUPABASE_SERVICE_ROLE_KEY in the environment or a git-ignored .env file."
        )
    return url, key


def sanitize_error(value: Any, limit: int = 500) -> str:
    text = str(value).replace("\r", " ").replace("\n", " ").strip()
    # Defense in depth: never let a configured secret leak into logs.
    for secret_name in ("SUPABASE_SERVICE_ROLE_KEY",):
        secret = os.environ.get(secret_name)
        if secret and secret in text:
            text = text.replace(secret, "[REDACTED]")
    if len(text) > limit:
        text = text[: limit - 3] + "..."
    return text


def resolve_data_paths(data_dir: Path, source_root: Path | None, final_matches: Path | None, steles_rows: Path | None):
    data_dir = data_dir.expanduser().resolve()
    source_root = (source_root.expanduser().resolve() if source_root else data_dir)
    matches_path = (final_matches.expanduser().resolve() if final_matches else data_dir / "final_matches.csv")
    steles_path = (steles_rows.expanduser().resolve() if steles_rows else data_dir / "steles_rows.csv")
    return data_dir, source_root, matches_path, steles_path


def find_workbooks(source_root: Path) -> dict[str, Path]:
    """Return basename -> path for all steles_*.xlsx workbooks under source_root."""
    found: dict[str, Path] = {}
    if not source_root.is_dir():
        return found
    for path in sorted(source_root.rglob("steles_*.xlsx")):
        if not path.is_file() or path.name.startswith("~$"):
            continue
        if not re.match(r"^steles_\d+\.xlsx$", path.name):
            continue
        if path.name in found:
            raise ValueError(
                f"Multiple workbooks named {path.name}: {found[path.name]} and {path}"
            )
        found[path.name] = path
    return found


def load_final_matches(path: Path) -> list[dict[str, Any]]:
    """Read final_matches.csv and assert soldier ids and photo rows are unique."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing final_matches.csv: {path}")
    required = {"file", "excel_row", "solda_id", "method"}
    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_keys: set[tuple[str, int]] = set()
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"Empty CSV: {path}")
        missing = required - set(reader.fieldnames)
        if missing:
            raise ValueError(f"final_matches.csv missing columns: {sorted(missing)}")
        for line_no, row in enumerate(reader, start=2):
            file_name = (row.get("file") or "").strip()
            raw_row = (row.get("excel_row") or "").strip()
            soldier_id = (row.get("solda_id") or "").strip()
            method = (row.get("method") or "").strip()
            if not file_name or not raw_row or not soldier_id:
                raise ValueError(f"final_matches.csv line {line_no}: empty required field")
            try:
                excel_row = int(raw_row)
            except ValueError as exc:
                raise ValueError(
                    f"final_matches.csv line {line_no}: invalid excel_row {raw_row!r}"
                ) from exc
            if excel_row < 1:
                raise ValueError(f"final_matches.csv line {line_no}: excel_row must be >= 1")
            if not UUID_RE.match(soldier_id):
                raise ValueError(
                    f"final_matches.csv line {line_no}: invalid solda_id {soldier_id!r}"
                )
            normalized_id = soldier_id.lower()
            key = (file_name, excel_row)
            if key in seen_keys:
                raise ValueError(
                    f"final_matches.csv: duplicate (file, excel_row) {key} at line {line_no}"
                )
            if normalized_id in seen_ids:
                raise ValueError(
                    f"final_matches.csv: duplicate solda_id {soldier_id} at line {line_no}"
                )
            seen_keys.add(key)
            seen_ids.add(normalized_id)
            rows.append(
                {
                    "file": file_name,
                    "excel_row": excel_row,
                    "solda_id": soldier_id,
                    "method": method,
                }
            )
    if not rows:
        raise ValueError(f"final_matches.csv is empty: {path}")
    rows.sort(key=lambda item: (item["file"], item["excel_row"]))
    return rows


def load_steles_rows(path: Path) -> dict[tuple[str, int], dict[str, Any]]:
    """Read steles_rows.csv keyed by (file, excel_row)."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing steles_rows.csv: {path}")
    required = {"file", "excel_row", "Nom", "Prénom", "Conflit", "Type de tombe", "Source"}
    result: dict[tuple[str, int], dict[str, Any]] = {}
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"Empty CSV: {path}")
        missing = required - set(reader.fieldnames)
        if missing:
            raise ValueError(f"steles_rows.csv missing columns: {sorted(missing)}")
        for line_no, row in enumerate(reader, start=2):
            file_name = (row.get("file") or "").strip()
            raw_row = (row.get("excel_row") or "").strip()
            if not file_name or not raw_row:
                raise ValueError(f"steles_rows.csv line {line_no}: missing file/excel_row")
            try:
                excel_row = int(raw_row)
            except ValueError as exc:
                raise ValueError(
                    f"steles_rows.csv line {line_no}: invalid excel_row {raw_row!r}"
                ) from exc
            key = (file_name, excel_row)
            if key in result:
                raise ValueError(f"steles_rows.csv: duplicate (file, excel_row) {key}")
            raw_tomb_type = (row.get("Type de tombe") or "").strip()
            result[key] = {
                "file": file_name,
                "excel_row": excel_row,
                "nom": (row.get("Nom") or "").strip(),
                "prenom": (row.get("Prénom") or "").strip(),
                "conflit": (row.get("Conflit") or "").strip(),
                "tomb_type": raw_tomb_type or None,
                "source": (row.get("Source") or "").strip(),
                "date_deces": (row.get("Date de décès") or "").strip(),
            }
    return result


def load_selection_file(path: Path) -> list[dict[str, Any]]:
    """Read a custom selection CSV (columns: file, excel_row [, category])."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing selection file: {path}")
    selected: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"Empty selection CSV: {path}")
        for line_no, row in enumerate(reader, start=2):
            file_name = (row.get("file") or "").strip()
            raw_row = (row.get("excel_row") or row.get("row") or "").strip()
            if not file_name or not raw_row:
                raise ValueError(f"selection file line {line_no}: missing file/excel_row")
            excel_row = int(raw_row)
            key = (file_name, excel_row)
            if key in seen:
                raise ValueError(f"selection file: duplicate {key}")
            seen.add(key)
            selected.append(
                {
                    "file": file_name,
                    "excel_row": excel_row,
                    "category": (row.get("category") or "selection").strip() or "selection",
                }
            )
    return selected


def select_test_batch(
    matches: list[dict[str, Any]],
    steles: dict[tuple[str, int], dict[str, Any]],
) -> list[dict[str, Any]]:
    """Deterministically pick the requested 50-soldier test batch.

    Composition:
    - 20 non-QR rows with a tomb type (at least one ossuaire and one tombe collective)
    - 20 non-QR rows with Source == "Fiche seulement"
    - 10 rows resolved by method == "qr"
    """
    sorted_matches = sorted(matches, key=lambda item: (item["file"], item["excel_row"]))

    def info(match: dict[str, Any]) -> dict[str, Any] | None:
        return steles.get((match["file"], match["excel_row"]))

    def is_qr(match: dict[str, Any]) -> bool:
        return match["method"].strip().lower() == "qr"

    chosen: list[dict[str, Any]] = []
    chosen_keys: set[tuple[str, int]] = set()
    chosen_ids: set[str] = set()

    def add(match: dict[str, Any], category: str) -> None:
        key = (match["file"], match["excel_row"])
        soldier_id = match["solda_id"].lower()
        if key in chosen_keys or soldier_id in chosen_ids:
            return
        chosen_keys.add(key)
        chosen_ids.add(soldier_id)
        item = dict(match)
        item["test_category"] = category
        chosen.append(item)

    non_qr = [m for m in sorted_matches if not is_qr(m) and info(m)]

    # 1) 20 with a tomb type: force an ossuaire and a tombe collective first.
    tomb_candidates = [m for m in non_qr if info(m) and info(m)["tomb_type"]]
    for wanted_type in ("ossuaire", "tombe collective"):
        pick = next(
            (
                m
                for m in tomb_candidates
                if (info(m) or {}).get("tomb_type", "").lower() == wanted_type
                and (m["file"], m["excel_row"]) not in chosen_keys
            ),
            None,
        )
        if pick is None:
            raise ValueError(
                f"Test selection impossible: no matched row with tomb type {wanted_type!r}"
            )
        add(pick, "tomb_type_group")
    for match in tomb_candidates:
        if sum(1 for item in chosen if item.get("test_category") == "tomb_type_group") >= 20:
            break
        add(match, "tomb_type_group")

    # 2) 10 resolved by QR. Prefer distinct names so the contact sheet is easier
    # to inspect visually; fall back to any remaining QR rows if needed.
    qr_candidates = [
        m for m in sorted_matches if is_qr(m) and info(m) and m["solda_id"].lower() not in chosen_ids
    ]
    seen_qr_names: set[tuple[str, str]] = set()
    qr_count = 0
    for match in qr_candidates:
        if qr_count >= 10:
            break
        st = info(match) or {}
        name_key = (st.get("nom", "").casefold(), st.get("prenom", "").casefold())
        if name_key in seen_qr_names:
            continue
        before = len(chosen)
        add(match, "qr_group")
        if len(chosen) > before:
            seen_qr_names.add(name_key)
            qr_count += 1
    for match in qr_candidates:
        if qr_count >= 10:
            break
        before = len(chosen)
        add(match, "qr_group")
        if len(chosen) > before:
            qr_count += 1

    # 3) 20 "Fiche seulement" non-QR rows.
    fiche_candidates = [
        m
        for m in non_qr
        if (info(m) or {}).get("source", "").strip().lower() == "fiche seulement"
        and m["solda_id"].lower() not in chosen_ids
    ]
    fiche_count = 0
    for match in fiche_candidates:
        if fiche_count >= 20:
            break
        before = len(chosen)
        add(match, "fiche_seulement_group")
        if len(chosen) > before:
            fiche_count += 1

    if len(chosen) != 50:
        raise ValueError(f"Test selection expected 50 rows, got {len(chosen)}")
    category_counts = {
        category: sum(1 for item in chosen if item.get("test_category") == category)
        for category in ("tomb_type_group", "fiche_seulement_group", "qr_group")
    }
    if category_counts != {
        "tomb_type_group": 20,
        "fiche_seulement_group": 20,
        "qr_group": 10,
    }:
        raise ValueError(f"Test selection composition mismatch: {category_counts}")
    tomb_types = {
        (info(item) or {}).get("tomb_type")
        for item in chosen
        if item.get("test_category") == "tomb_type_group"
    }
    if "ossuaire" not in tomb_types or "tombe collective" not in tomb_types:
        raise ValueError("Test selection must include an ossuaire and a tombe collective")
    if len({item["solda_id"].lower() for item in chosen}) != 50:
        raise ValueError("Test selection contains duplicate soldier ids")
    chosen.sort(key=lambda item: (item["file"], item["excel_row"]))
    return chosen


def write_selection_manifest(
    path: Path,
    selected: list[dict[str, Any]],
    steles: dict[tuple[str, int], dict[str, Any]],
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "category",
                "file",
                "excel_row",
                "solda_id",
                "method",
                "source",
                "tomb_type",
                "nom",
                "prenom",
                "conflit",
                "date_deces",
            ]
        )
        for match in selected:
            st = steles.get((match["file"], match["excel_row"]), {})
            writer.writerow(
                [
                    match.get("test_category") or match.get("category") or "",
                    match["file"],
                    match["excel_row"],
                    match["solda_id"],
                    match.get("method", ""),
                    st.get("source", ""),
                    st.get("tomb_type") or "",
                    st.get("nom", ""),
                    st.get("prenom", ""),
                    st.get("conflit", ""),
                    st.get("date_deces", ""),
                ]
            )


@dataclass
class ConvertedImage:
    webp: bytes
    width: int
    height: int
    warning: str | None = None


def convert_image_bytes(raw: bytes) -> ConvertedImage:
    """Validate an embedded image and convert it to WebP q80 method 6, no resize."""
    if not raw:
        raise ImageValidationError("empty image data")
    try:
        image = Image.open(io.BytesIO(raw))
        image.load()
    except Exception as exc:  # Pillow raises several exception types
        raise ImageValidationError(
            f"cannot decode image: {type(exc).__name__}: {exc}"
        ) from exc

    width, height = image.size
    warning = None
    if (width, height) != EXPECTED_IMAGE_SIZE:
        warning = (
            f"unexpected image dimensions {width}x{height} "
            f"(expected {EXPECTED_IMAGE_SIZE[0]}x{EXPECTED_IMAGE_SIZE[1]})"
        )

    try:
        rgb = image.convert("RGB")
    except Exception as exc:
        raise ImageValidationError(
            f"cannot convert image to RGB: {type(exc).__name__}: {exc}"
        ) from exc

    buffer = io.BytesIO()
    try:
        rgb.save(
            buffer,
            format="WEBP",
            quality=WEBP_QUALITY,
            method=WEBP_METHOD,
        )
    except Exception as exc:
        raise ImageValidationError(
            f"cannot encode WebP: {type(exc).__name__}: {exc}"
        ) from exc

    webp = buffer.getvalue()
    if not webp:
        raise ImageValidationError("WebP encoder returned empty output")
    if len(webp) >= MAX_OBJECT_BYTES:
        raise ImageValidationError(
            f"WebP output is too large: {len(webp)} bytes (limit {MAX_OBJECT_BYTES})"
        )
    try:
        with Image.open(io.BytesIO(webp)) as check:
            check.load()
            if check.format != "WEBP":
                raise ImageValidationError(f"unexpected output format: {check.format}")
            if check.size != (width, height):
                raise ImageValidationError(
                    f"WebP dimensions changed: {check.size} vs {(width, height)}"
                )
    except ImageValidationError:
        raise
    except Exception as exc:
        raise ImageValidationError(
            f"generated WebP cannot be opened: {type(exc).__name__}: {exc}"
        ) from exc

    return ConvertedImage(webp=webp, width=width, height=height, warning=warning)


class SupabaseClient:
    """Minimal Supabase REST + Storage client using the service-role key."""

    def __init__(
        self,
        url: str,
        key: str,
        timeout: float = 30.0,
        max_retries: int = 5,
    ) -> None:
        self.url = url.rstrip("/")
        self._key = key
        self.timeout = timeout
        self.max_retries = max_retries
        self._local = threading.local()

    def _session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = requests.Session()
            session.headers.update(
                {
                    "apikey": self._key,
                    "Authorization": f"Bearer {self._key}",
                }
            )
            self._local.session = session
        return session

    def _sleep(self, attempt: int, response: requests.Response | None) -> None:
        base = min(30.0, 0.5 * (2**attempt))
        delay = base + random.uniform(0, 0.25 * base)
        if response is not None:
            retry_after = response.headers.get("Retry-After")
            if retry_after:
                try:
                    delay = max(0.0, min(30.0, float(retry_after)))
                except ValueError:
                    pass
        time.sleep(delay)

    def request(self, method: str, url: str, **kwargs: Any) -> requests.Response:
        timeout = kwargs.pop("timeout", self.timeout)
        attempt = 0
        while True:
            try:
                response = self._session().request(method, url, timeout=timeout, **kwargs)
            except requests.RequestException as exc:
                if attempt >= self.max_retries:
                    raise SupabaseError(
                        f"{method} request failed after retries: {type(exc).__name__}: {exc}"
                    ) from exc
                self._sleep(attempt, None)
                attempt += 1
                continue
            if response.status_code in RETRY_STATUSES and attempt < self.max_retries:
                self._sleep(attempt, response)
                attempt += 1
                continue
            return response

    @staticmethod
    def _error_detail(response: requests.Response) -> str:
        text = response.text or ""
        try:
            payload = response.json()
        except ValueError:
            return sanitize_error(text, 400)
        if isinstance(payload, dict):
            parts = []
            for key in ("error", "message", "error_description", "details", "hint"):
                value = payload.get(key)
                if value:
                    parts.append(f"{key}={value}")
            if parts:
                return sanitize_error("; ".join(parts), 400)
        return sanitize_error(text, 400)

    def ensure_ok(self, response: requests.Response, context: str) -> requests.Response:
        if 200 <= response.status_code < 300:
            return response
        detail = self._error_detail(response)
        raise SupabaseError(
            f"{context} failed (HTTP {response.status_code}): {detail}",
            status_code=response.status_code,
            detail=detail,
        )

    # ---- Storage ----
    def public_url(self, storage_path: str) -> str:
        return (
            f"{self.url}/storage/v1/object/public/{BUCKET_NAME}/"
            f"{quote(storage_path, safe='/')}"
        )

    def upload_object(self, storage_path: str, data: bytes) -> requests.Response:
        url = (
            f"{self.url}/storage/v1/object/{BUCKET_NAME}/"
            f"{quote(storage_path, safe='/')}"
        )
        return self.request(
            "POST",
            url,
            headers={
                "Content-Type": "image/webp",
                "x-upsert": "false",
            },
            data=data,
        )

    def delete_objects(self, prefixes: list[str]) -> requests.Response:
        url = f"{self.url}/storage/v1/object/{BUCKET_NAME}"
        return self.request("DELETE", url, json={"prefixes": prefixes})

    def list_objects(self, prefix: str = "", limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
        url = f"{self.url}/storage/v1/object/list/{BUCKET_NAME}"
        response = self.request(
            "POST",
            url,
            json={
                "prefix": prefix,
                "limit": limit,
                "offset": offset,
                "sortBy": {"column": "name", "order": "asc"},
            },
        )
        self.ensure_ok(response, f"list storage objects prefix={prefix!r}")
        payload = response.json()
        if not isinstance(payload, list):
            raise SupabaseError(f"Unexpected storage list response: {type(payload).__name__}")
        return payload

    def public_get(self, storage_path: str) -> requests.Response:
        """GET through the public URL without credentials (verifies public read)."""
        url = self.public_url(storage_path)
        attempt = 0
        while True:
            try:
                response = requests.get(url, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt >= self.max_retries:
                    raise SupabaseError(
                        f"Public GET {storage_path} failed: {type(exc).__name__}: {exc}"
                    ) from exc
                self._sleep(attempt, None)
                attempt += 1
                continue
            if response.status_code in RETRY_STATUSES and attempt < self.max_retries:
                self._sleep(attempt, response)
                attempt += 1
                continue
            return response

    def public_head(self, storage_path: str) -> requests.Response:
        """HEAD through the public URL without credentials."""
        url = self.public_url(storage_path)
        attempt = 0
        while True:
            try:
                response = requests.head(url, timeout=self.timeout, allow_redirects=True)
            except requests.RequestException as exc:
                if attempt >= self.max_retries:
                    raise SupabaseError(
                        f"Public HEAD {storage_path} failed: {type(exc).__name__}: {exc}"
                    ) from exc
                self._sleep(attempt, None)
                attempt += 1
                continue
            if response.status_code in RETRY_STATUSES and attempt < self.max_retries:
                self._sleep(attempt, response)
                attempt += 1
                continue
            return response

    # ---- Database (PostgREST) ----
    def select_rows(
        self,
        table: str,
        params: dict[str, str] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> requests.Response:
        url = f"{self.url}/rest/v1/{table}"
        headers = dict(extra_headers or {})
        return self.request("GET", url, params=params or {}, headers=headers)

    def count_rows(self, table: str, params: dict[str, str] | None = None) -> int:
        query = dict(params or {})
        query["select"] = "id"
        query["limit"] = "1"
        response = self.select_rows(
            table,
            query,
            extra_headers={"Prefer": "count=exact", "Range": "0-0"},
        )
        self.ensure_ok(response, f"count {table}")
        content_range = response.headers.get("Content-Range", "")
        if "/" in content_range:
            total_part = content_range.rsplit("/", 1)[1].strip()
            if total_part.isdigit():
                return int(total_part)
        # Fallback when PostgREST did not return a count header.
        payload = response.json()
        return len(payload) if isinstance(payload, list) else 0

    def fetch_tomb_row(self, soldier_id: str, position: int = 1) -> dict[str, Any] | None:
        response = self.select_rows(
            TABLE_NAME,
            {
                "select": "id,soldier_id,storage_path,tomb_type,position,source_file,source_row,import_batch,created_at",
                "soldier_id": f"eq.{soldier_id}",
                "position": f"eq.{position}",
            },
        )
        self.ensure_ok(response, "select solda_tomb_images row")
        rows = response.json()
        if not isinstance(rows, list):
            raise SupabaseError("Unexpected solda_tomb_images select response")
        return rows[0] if rows else None

    def fetch_tomb_row_by_source(self, source_file: str, source_row: int) -> dict[str, Any] | None:
        response = self.select_rows(
            TABLE_NAME,
            {
                "select": "id,soldier_id,storage_path,tomb_type,position,source_file,source_row,import_batch,created_at",
                "source_file": f"eq.{source_file}",
                "source_row": f"eq.{source_row}",
            },
        )
        self.ensure_ok(response, "select solda_tomb_images by source")
        rows = response.json()
        if not isinstance(rows, list):
            raise SupabaseError("Unexpected solda_tomb_images select response")
        return rows[0] if rows else None

    def insert_tomb_row(
        self,
        *,
        soldier_id: str,
        storage_path: str,
        tomb_type: str | None,
        position: int,
        source_file: str,
        source_row: int,
        import_batch: str,
    ) -> list[dict[str, Any]]:
        url = f"{self.url}/rest/v1/{TABLE_NAME}"
        body = [
            {
                "soldier_id": soldier_id,
                "storage_path": storage_path,
                "tomb_type": tomb_type,
                "position": position,
                "source_file": source_file,
                "source_row": source_row,
                "import_batch": import_batch,
            }
        ]
        response = self.request(
            "POST",
            url,
            json=body,
            headers={"Prefer": "resolution=ignore-duplicates,return=representation"},
        )
        self.ensure_ok(response, f"insert {TABLE_NAME}")
        if response.status_code == 204 or not response.content:
            return []
        payload = response.json()
        if isinstance(payload, list):
            return payload
        if isinstance(payload, dict):
            return [payload]
        return []

    def batch_rows(self, batch_name: str) -> list[dict[str, Any]]:
        """Return all solda_tomb_images rows for a batch (paginated)."""
        rows: list[dict[str, Any]] = []
        page_size = 1000
        offset = 0
        while True:
            response = self.select_rows(
                TABLE_NAME,
                {
                    "select": "id,soldier_id,storage_path,tomb_type,position,source_file,source_row,import_batch,created_at",
                    "import_batch": f"eq.{batch_name}",
                    "order": "id.asc",
                    "limit": str(page_size),
                    "offset": str(offset),
                },
            )
            self.ensure_ok(response, f"fetch batch {batch_name!r}")
            page = response.json()
            if not isinstance(page, list):
                raise SupabaseError("Unexpected batch select response")
            rows.extend(page)
            if len(page) < page_size:
                break
            offset += page_size
        return rows

    def delete_batch_rows(self, batch_name: str) -> None:
        url = f"{self.url}/rest/v1/{TABLE_NAME}"
        response = self.request(
            "DELETE",
            url,
            params={"import_batch": f"eq.{batch_name}"},
            headers={"Prefer": "return=minimal"},
        )
        self.ensure_ok(response, f"delete batch rows {batch_name!r}")


def row_mismatches(
    row: dict[str, Any],
    *,
    soldier_id: str,
    storage_path: str,
    tomb_type: str | None,
    source_file: str,
    source_row: int,
    position: int = 1,
) -> list[str]:
    mismatches: list[str] = []
    if str(row.get("soldier_id", "")).lower() != soldier_id.lower():
        mismatches.append(f"soldier_id={row.get('soldier_id')!r}")
    if str(row.get("storage_path", "")) != storage_path:
        mismatches.append(f"storage_path={row.get('storage_path')!r}")
    row_tomb = row.get("tomb_type")
    row_tomb = row_tomb.strip() if isinstance(row_tomb, str) and row_tomb.strip() else None
    if row_tomb != (tomb_type or None):
        mismatches.append(f"tomb_type={row.get('tomb_type')!r}")
    if str(row.get("source_file", "")) != source_file:
        mismatches.append(f"source_file={row.get('source_file')!r}")
    try:
        row_source_row = int(row.get("source_row"))
    except (TypeError, ValueError):
        row_source_row = None
    if row_source_row != int(source_row):
        mismatches.append(f"source_row={row.get('source_row')!r}")
    try:
        row_position = int(row.get("position"))
    except (TypeError, ValueError):
        row_position = None
    if row_position != int(position):
        mismatches.append(f"position={row.get('position')!r}")
    return mismatches


def load_state(path: Path | None) -> dict[tuple[str, int], dict[str, Any]]:
    completed: dict[tuple[str, int], dict[str, Any]] = {}
    if path is None or not path.is_file():
        return completed
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if record.get("status") != "done":
                continue
            try:
                key = (str(record["file"]), int(record["row"]))
            except (KeyError, TypeError, ValueError):
                continue
            completed[key] = record
    return completed


class StateWriter:
    """Append-only JSONL state writer (flush per line for crash resumability)."""

    def __init__(self, path: Path | None):
        self.path = path
        self._handle = None

    def __enter__(self) -> "StateWriter":
        if self.path is not None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self._handle = self.path.open("a", encoding="utf-8")
        return self

    def append(self, record: dict[str, Any]) -> None:
        if self._handle is None:
            return
        self._handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        self._handle.flush()

    def __exit__(self, exc_type, exc, tb) -> None:
        if self._handle is not None:
            self._handle.close()
            self._handle = None


class CsvLogWriter:
    HEADER = ["file", "row", "soldier_id", "status", "error"]

    def __init__(self, path: Path | None):
        self.path = path
        self._handle = None
        self._writer = None

    def __enter__(self) -> "CsvLogWriter":
        if self.path is not None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            needs_header = not self.path.exists() or self.path.stat().st_size == 0
            self._handle = self.path.open("a", newline="", encoding="utf-8")
            self._writer = csv.writer(self._handle)
            if needs_header:
                self._writer.writerow(self.HEADER)
                self._handle.flush()
        return self

    def write(self, file_name: str, row: int, soldier_id: str, status: str, error: str = "") -> None:
        if self._writer is None:
            return
        self._writer.writerow([file_name, row, soldier_id, status, sanitize_error(error, 500)])
        if self._handle is not None:
            self._handle.flush()

    def __exit__(self, exc_type, exc, tb) -> None:
        if self._handle is not None:
            self._handle.close()
            self._handle = None
            self._writer = None


def storage_path_for(soldier_id: str, position: int = 1) -> str:
    return f"{soldier_id}/{position}.webp"


def safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or "batch"


def write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_suffix(path.suffix + ".tmp")
    temp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temp_path.replace(path)


def format_mb(num_bytes: float) -> float:
    return round(num_bytes / 1_000_000, 2)


def summarize_webp_sizes(sizes: Iterable[int], projected_total: int = EXPECTED_TOTAL_IMAGES) -> dict[str, Any]:
    values = [int(v) for v in sizes if v is not None and int(v) >= 0]
    if not values:
        return {
            "count": 0,
            "total_bytes": 0,
            "avg_bytes": 0,
            "min_bytes": 0,
            "max_bytes": 0,
            "projected_total_mb": 0.0,
        }
    total = sum(values)
    avg = total / len(values)
    return {
        "count": len(values),
        "total_bytes": total,
        "avg_bytes": round(avg, 1),
        "min_bytes": min(values),
        "max_bytes": max(values),
        "projected_total_mb": format_mb(avg * projected_total),
    }
