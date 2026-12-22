# Stèle illustrations — import scripts

Scripts Python 3 pour importer les illustrations de stèles (WebP) dans Supabase Storage
(`soldier-tombs`) et la table `public.solda_tomb_images`.

> Ces images sont des **illustrations générées** (nom, unité, dates, QR, mention
> « Image d'illustration »), pas des photographies réelles de tombes. L'interface les
> nomme **« Stèle commémorative (illustration) »**.

## Prérequis

- Python 3.10+ avec `pip install -r scripts/stele-images/requirements.txt`
- Un fichier `.env` **ignoré par git** à la racine du dépôt (ou variables d'environnement) :

```bash
SUPABASE_URL=https://<projet>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<clé service-role>
```

La clé service-role n'est jamais affichée ni journalisée. Ne jamais la mettre dans le
navigateur, dans git ou dans un log.

## Données sources

Dans le dossier de données (`--data-dir`) :

- `final_matches.csv` : **seule source de vérité** du matching (`file`, `excel_row`,
  `solda_id`, `method`). Le script vérifie l'unicité des `solda_id` et des couples
  (`file`, `excel_row`) à chaque démarrage.
- `steles_rows.csv` : colonnes texte des stèles (`Type de tombe`, `Source`, noms, …).
- Dossiers `steles_complet_*` contenant les 70 classeurs `steles_001.xlsx … 070.xlsx`
  (recherchés récursivement sous `--source-root`, par défaut `--data-dir`).

Chaque ligne Excel correspond à une image intégrée dans la colonne 1. L'image est
convertie en **WebP, qualité 80, méthode 6, RGB, sans redimensionnement** ; elle doit
être < 1 Mo (taille attendue 246×300 px, un avertissement est journalisé sinon).

## Import

```bash
# Simulation complète du lot de test, aucune écriture Supabase
python3 scripts/stele-images/import_tomb_images.py \
  --data-dir "/chemin/vers/New folder" \
  --test-batch --dry-run --batch-name steles-test-50

# Import réel du lot de test (50 soldats : 20 avec type de tombe dont 1 ossuaire
# et 1 tombe collective, 20 « Fiche seulement », 10 résolus par method=qr)
python3 scripts/stele-images/import_tomb_images.py \
  --data-dir "/chemin/vers/New folder" \
  --test-batch --limit 50 --batch-name steles-test-50

# Import complet par tranches de 5 000 (après validation explicite)
python3 scripts/stele-images/import_tomb_images.py \
  --data-dir "/chemin/vers/New folder" \
  --batch-name steles-full-v1 --limit 5000
```

Options principales :

- `--dry-run` : aucune écriture Supabase (pas d'upload, pas d'insertion, pas d'avancée
  d'état). Les images sont décodées/converties et validées ; le log local est écrit.
- `--limit N` : nombre maximum de nouvelles lignes traitées dans cette exécution
  (les lignes déjà terminées dans le fichier d'état ne comptent pas).
- `--batch-name` : valeur stockée dans `import_batch` (défaut `steles-import`).
- `--test-batch` : sélection déterministe des 50 soldats de test.
- `--selection-file CSV` : restreindre à des lignes `file,excel_row` précises.
- `--verify` : vérifie les lignes DB et les objets publics existants sans écrire.
- `--workers` (défaut 8), `--timeout`, `--max-retries`.
- `--max-projected-storage-mb` (défaut 900), `--max-projected-db-mb` (défaut 450),
  `--base-db-mb` : garde-fous d'abandon.

Comportement :

1. Upload dans `soldier-tombs/<soldier_id>/1.webp` avec `x-upsert: false` (jamais
   d'écrasement). Si l'objet existe déjà, il est relu via l'URL publique et comparé
   octet pour octet, puis la ligne DB est vérifiée.
2. Insertion dans `solda_tomb_images` avec `on conflict do nothing`
   (`Prefer: resolution=ignore-duplicates`), `position = 1`.
3. Reprise via `import_state_<batch>.jsonl` (une ligne JSON par succès, flush immédiat).
   Les erreurs ne sont pas marquées terminées et sont retentées au prochain passage.
4. Log détaillé `import_log.csv` (`file,row,soldier_id,status,error`), résumé JSON
   `import_summary_<batch>.json`, manifest du lot de test
   `test_batch_selection_<batch>.csv`.
5. Erreurs individuelles (image corrompue, ligne sans image, classeur manquant, réseau)
   journalisées puis poursuite du traitement. Code de sortie : `0` si aucune erreur,
   `1` si des erreurs ont été journalisées, `2` si un garde-fou a interrompu l'import.

Les fichiers d'état, logs et feuilles de contact sont écrits dans `.stele-import/`
(ignoré par git), configurable via `--output-dir` ou `STELE_OUTPUT_DIR`.

## Rapport, feuille de contact et vérification

```bash
# Rapport usage Storage/DB, tailles WebP et extrapolation
python3 scripts/stele-images/report_batch.py --batch-name steles-test-50

# Feuille de contact HTML (nom/date solda à côté de l'URL publique de l'image)
python3 scripts/stele-images/generate_contact_sheet.py --batch-name steles-test-50

# Vérification ultérieure (HEAD public + lignes DB)
python3 scripts/stele-images/import_tomb_images.py \
  --data-dir "/chemin/vers/New folder" --test-batch --verify --batch-name steles-test-50
```

Un lot de test peut être rejoué sans doublon avec un état neuf :

```bash
python3 scripts/stele-images/import_tomb_images.py \
  --data-dir "/chemin/vers/New folder" --test-batch --batch-name steles-test-50 \
  --state-file /tmp/stele-state-fresh.jsonl
```

## Rollback d'un lot (`import_batch`)

**À n'exécuter que sur demande explicite.** Supprime d'abord les objets Storage du lot,
puis les lignes `solda_tomb_images` du lot, et archive le fichier d'état pour permettre
une réimportation propre. Les lignes `solda` ne sont jamais touchées.

```bash
# Simulation
python3 scripts/stele-images/rollback_tomb_images.py --batch-name steles-test-50 --dry-run

# Suppression réelle
python3 scripts/stele-images/rollback_tomb_images.py --batch-name steles-test-50
```

En cas d'échec de suppression d'objets Storage, les lignes DB sont conservées afin de
pouvoir relancer le rollback sans laisser d'objets orphelins.
