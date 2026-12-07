# Soldats musulmans — MVP

Table `public.solda` + import Excel + interface de consultation en lecture seule.

## 1. Migration

Les migrations sont, dans l'ordre :

1. `supabase/migrations/20261205090000_create_solda.sql` : table `solda`, index et
   politique de lecture publique.
2. `supabase/migrations/20261207090000_add_solda_trigram_indexes.sql` : extension
   `pg_trgm` et index GIN pour la recherche par nom/prénom.
3. `supabase/migrations/20261207230000_create_solda_search_mv.sql` : vue
   matérialisée `solda_search_mv` pour le comptage exact, et fonction de
   rafraîchissement réservée au rôle `service_role`.

Dans le tableau de bord Supabase du projet cible : **SQL Editor → New query**, coller le
contenu de chaque fichier, puis l'exécuter dans cet ordre. Les migrations sont
idempotentes (`create table if not exists`, `create index if not exists`,
`drop policy if exists`, `create or replace function`).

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

Après un import réussi, le script appelle automatiquement
`public.refresh_solda_search_mv()` pour recalculer la vue de comptage. Si ce
rafraîchissement échoue, le script affiche l'erreur et termine avec un code de sortie
non nul, car les lignes importées sont déjà enregistrées mais les totaux de recherche
peuvent être périmés. Dans ce cas, exécuter manuellement dans **SQL Editor** :

```sql
refresh materialized view public.solda_search_mv;
```

`REFRESH MATERIALIZED VIEW CONCURRENTLY` ne peut pas être appelé depuis une fonction
PostgREST. Le rafraîchissement automatique est donc non concurrent : il bloque
brièvement les comptages pendant son exécution. Lancer les imports hors des heures de
forte affluence.

Si l'import échoue avant la fin, la vue n'est pas rafraîchie. L'import étant
idempotent, le relancer termine l'écriture puis rafraîchit la vue.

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
restent réservées à la clé service-role utilisée par le script d'import, qui peut
aussi rafraîchir la vue de comptage.

La vue `solda_search_mv` ne peut pas avoir de RLS : PostgreSQL ne le permet pas pour
les vues matérialisées. Son accès est donc contrôlé uniquement par les `GRANT` :
`SELECT` pour `anon`, `authenticated` et `service_role`, aucun droit d'écriture. Elle
n'expose que `id`, `conflit`, `nom` et `prenom`, qui sont déjà publics via la politique
`SELECT` de `solda`. Aucune donnée sensible supplémentaire n'est exposée. Si une
politique RLS restrictive est ajoutée un jour à `solda`, la vue devra être remplacée
(par exemple par une table maintenue par triggers) pour ne pas contourner cette
restriction.

La fonction `refresh_solda_search_mv()` est `SECURITY DEFINER` et son exécution est
révoquée pour `public`, `anon` et `authenticated` ; seul `service_role` peut l'appeler.

## 6. Performance de recherche

La recherche par nom ou prénom utilise `ILIKE '%terme%'`. Les index btree classiques
ne peuvent pas servir un wildcard en début de motif : PostgreSQL doit parcourir la
table. La migration `20261207090000_add_solda_trigram_indexes.sql` active `pg_trgm`
et ajoute deux index GIN sur `nom` et `prenom`.

Appliquer cette migration après l'import initial, en collant son contenu dans
**SQL Editor** :

```sql
-- supabase/migrations/20261207090000_add_solda_trigram_indexes.sql
```

La migration est idempotente et fonctionne que `pg_trgm` soit installé dans
`extensions` ou déjà dans `public`. `CREATE INDEX` prend un verrou `SHARE` qui
bloque les écritures pendant la construction (les lectures restent disponibles) :
ne pas l'exécuter pendant un import.

Le total exact (`count: 'exact'`) reste la partie la plus coûteuse : PostgREST
exécute un second scan de tous les résultats pour le compter. La migration
`20261207230000_create_solda_search_mv.sql` ajoute une vue étroite
`solda_search_mv(id, conflit, nom, prenom)` avec un index unique sur `id`, deux index
GIN trigram sur `nom`/`prenom` et un index btree sur `conflit`. L'appliquer après
l'import initial (ou lancer un rafraîchissement ensuite) : la vue est remplie avec les
données présentes au moment de sa création.

`getSoldats()` exécute maintenant deux requêtes en parallèle :

- le comptage exact (requête `HEAD`) sur `solda_search_mv` ;
- la page de résultats sur `solda`, avec le même tri et la même pagination.

La vue ne contient que quatre colonnes, donc le recheck du heap après les index GIN
lit beaucoup moins de pages que sur la table complète. Le total reste exact
(`count: 'exact'`) et la pagination n'est pas modifiée. Le comptage et la page
peuvent provenir de deux snapshots différents pendant un import ; c'est pourquoi la
vue doit être rafraîchie immédiatement après l'import.
