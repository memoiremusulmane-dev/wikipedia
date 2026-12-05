# Soldats musulmans — MVP

Table `public.solda` + import Excel + interface de consultation en lecture seule.

## 1. Migration

Le fichier de migration est `supabase/migrations/20261205090000_create_solda.sql`.

Dans le tableau de bord Supabase du projet cible : **SQL Editor → New query**, coller le
contenu du fichier, puis exécuter. La migration est idempotente (`create table if not
exists`, `create index if not exists`, `drop policy if exists`).

Avec la CLI Supabase, si le projet est lié :

```bash
supabase db push
```

La table contient :

- `id` (uuid, généré automatiquement)
- `conflit` (`WWI`, `WWII` ou `Indochina`, obligatoire)
- `nom`, `prenom`, `date_deces`, `lieu_deces`, `fiche_url`, `sepulture_url`,
  `source_file`, `raw_data` (jsonb)
- `source_id` (unique, identifiant stable de la ligne Excel)
- `created_at`

## 2. Variables d'environnement

Le script d'import lit `.env.local` (ou les variables du shell) :

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<projet>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<clé service-role>
```

La clé service-role ne doit jamais être exposée au navigateur. Pour que la page
publique utilise le rôle `anon` et la politique RLS de lecture seule, ajouter aussi :

```bash
NEXT_PUBLIC_SUPABASE_ANON_KEY=<clé anon>
```

Sans cette clé, les pages publiques utilisent la clé service-role côté serveur, en
lecture uniquement. Dans les deux cas, la clé service-role reste côté serveur.

## 3. Import

Les fichiers sont lus dans `~/projects/excel-data/` par défaut :

- `soldats_musulmans_1914-1918_et_1939-1945.xlsx`
- `soldats_musulmans_indochine_avec_tombes.xlsx`

Le classeur `soldats_musulmans_1939-1945_avec_tombes.xlsx` n'est pas importé
séparément : ses lignes sont déjà dans le classeur combiné.

Simulation, sans écriture :

```bash
npm run import:solda
```

Import réel, après confirmation de la cible :

```bash
npm run import:solda -- --execute --confirm-target=<hôte-supabase>
```

Exemple de cible : `abcdefghijklmno.supabase.co` (sans `https://`). Le script refuse
d'écrire si la cible ne correspond pas explicitement.

Options utiles :

```bash
npm run import:solda -- --limit=50
npm run import:solda -- --workbook=indochine
```

L'import est idempotent : une même ligne source a toujours le même `source_id`, et
l'écriture utilise `on conflict (source_id) do nothing`. Relancer le script ne crée
pas de doublons.

Répartition attendue :

| Conflit | Lignes |
| --- | ---: |
| WWI | 74 032 |
| WWII | 39 074 |
| Indochina | 11 727 |
| **Total** | **124 833** |

## 4. Interface

- `/soldats` : filtres WWI / WWII / Indochine, recherche par nom ou prénom,
  pagination.
- `/soldats/<id>` : fiche détaillée, liens source et données brutes de la ligne Excel.

## 5. Lecture seule

La migration active RLS sur `solda`, crée une politique `SELECT` pour `anon` et
`authenticated`, et révoque tous les droits d'écriture pour ces rôles. Les écritures
restent réservées à la clé service-role utilisée par le script d'import.
