-- =============================================================================
-- Prüfung nach Bootstrap und Migration (<dienst>-migrate, Schritt 3;
-- Betriebsschnittstelle Stufe 2, ADR 0001 §4 und §10.1). Gemeinsam für tcms und
-- fibu (vendorte Kopie); die Werte des Dienstes übergibt migrate.sh als
-- psql-Variablen aus packages/db/dienst.conf. Läuft mit psql als Eigentümer
-- (nur Katalogabfragen, keine Daten) und bricht mit allen Befunden ab.
-- Ausgaben nennen Rollen, Tabellen und Regeln, nie Werte.
--
--   Rollen   Laufzeitrolle: kein Superuser, NOBYPASSRLS, kein CREATEROLE/
--            CREATEDB/REPLICATION, Login, keine Mitgliedschaft (auch nicht im
--            Eigentümer), besitzt nichts; Eigentümer: kein Superuser,
--            NOBYPASSRLS.
--   Tabellen alle Tabellen in `public`, Eigentümer der Eigentümer; jede außer
--            `_prisma_migrations` (Ledger) und den Tabellen ohne Tenant
--            (OHNE_TENANT) hat ENABLE + FORCE ROW LEVEL SECURITY und genau die
--            Lesebedingung und Schreibbedingung der einen Policy (POLICY,
--            TENANT_AUSDRUCK).
--   Rechte   Laufzeitrolle nirgends TRUNCATE/REFERENCES/TRIGGER (TRUNCATE
--            umgeht RLS), auf den Tabellen aus NUR_ANHAENGEN kein
--            UPDATE/DELETE, auf den Tabellen ohne Tenant genau
--            OHNE_TENANT_RECHTE, auf dem Ledger nichts; kein CREATE im Schema
--            für Laufzeitrolle und PUBLIC, kein TEMP und kein CREATE in der
--            Datenbank, PUBLIC ohne CONNECT auf die Datenbank.
--            SELECT, INSERT, UPDATE und REFERENCES gibt es auch je Spalte; die
--            verbotenen prüft `has_any_column_privilege` (wahr bei einem Recht
--            auf der Tabelle oder auf irgendeiner Spalte), `has_table_privilege`
--            sähe einen reinen Spalten-Grant nicht. DELETE, TRUNCATE und
--            TRIGGER kennen keine Spaltenrechte.
--   Zusatz   ein Schema aus ZUSATZ_SCHEMA gehört dem Eigentümer, ebenso jede
--            Funktion darin; Laufzeitrolle und PUBLIC legen dort nichts an.
-- =============================================================================

\set ON_ERROR_STOP on
\set VERBOSITY terse
\set SHOW_CONTEXT never
SET client_min_messages = warning;
SET search_path = pg_catalog, public;

-- Werte des Dienstes für den DO-Block (psql ersetzt Variablen nicht in
-- Dollar-Literalen); sitzungslokal, keine Geheimnisse.
SELECT pg_catalog.set_config('lauf.owner_rolle', :'owner_rolle', false) AS lauf_1,
       pg_catalog.set_config('lauf.app_rolle', :'app_rolle', false) AS lauf_2,
       pg_catalog.set_config('lauf.policy', :'policy', false) AS lauf_3,
       pg_catalog.set_config('lauf.tenant_ausdruck', :'tenant_ausdruck', false) AS lauf_4,
       pg_catalog.set_config('lauf.nur_anhaengen', :'nur_anhaengen', false) AS lauf_5,
       pg_catalog.set_config('lauf.ohne_tenant', :'ohne_tenant', false) AS lauf_6,
       pg_catalog.set_config('lauf.ohne_tenant_rechte', :'ohne_tenant_rechte', false) AS lauf_7,
       pg_catalog.set_config('lauf.zusatz_schema', :'zusatz_schema', false) AS lauf_8 \gset

DO $pruefung$
DECLARE
  befunde text[] := '{}';
  app oid;
  owner oid;
  r record;
  t text;
  recht text;
  app_name CONSTANT text := pg_catalog.current_setting('lauf.app_rolle');
  owner_name CONSTANT text := pg_catalog.current_setting('lauf.owner_rolle');
  policy_name CONSTANT text := pg_catalog.current_setting('lauf.policy');
  tenant_ausdruck CONSTANT text := pg_catalog.current_setting('lauf.tenant_ausdruck');
  nur_anhaengen CONSTANT text[] := COALESCE(pg_catalog.string_to_array(
    NULLIF(pg_catalog.current_setting('lauf.nur_anhaengen'), ''), ','), '{}');
  ohne_tenant CONSTANT text[] := COALESCE(pg_catalog.string_to_array(
    NULLIF(pg_catalog.current_setting('lauf.ohne_tenant'), ''), ','), '{}');
  ohne_tenant_rechte CONSTANT text[] := COALESCE(pg_catalog.string_to_array(
    NULLIF(pg_catalog.current_setting('lauf.ohne_tenant_rechte'), ''), ','), '{}');
  zusatz CONSTANT text := NULLIF(pg_catalog.current_setting('lauf.zusatz_schema'), '');
  dml CONSTANT text[] := ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
BEGIN
  SELECT oid INTO app FROM pg_catalog.pg_roles WHERE rolname = app_name;
  SELECT oid INTO owner FROM pg_catalog.pg_roles WHERE rolname = owner_name;
  IF app IS NULL OR owner IS NULL THEN
    RAISE EXCEPTION 'Prüfung fehlgeschlagen: Rolle % oder % fehlt', app_name, owner_name;
  END IF;

  -- Rollen ---------------------------------------------------------------------
  SELECT * INTO r FROM pg_catalog.pg_roles WHERE oid = app;
  IF r.rolsuper THEN befunde := befunde || pg_catalog.format('%s ist Superuser', app_name); END IF;
  IF r.rolbypassrls THEN befunde := befunde || pg_catalog.format('%s hat BYPASSRLS', app_name); END IF;
  IF r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
    befunde := befunde || pg_catalog.format('%s hat CREATEROLE, CREATEDB oder REPLICATION', app_name);
  END IF;
  IF NOT r.rolcanlogin THEN
    befunde := befunde || pg_catalog.format('%s kann sich nicht anmelden', app_name);
  END IF;
  IF pg_catalog.pg_has_role(app, owner, 'MEMBER') THEN
    befunde := befunde || pg_catalog.format('%s ist Mitglied von %s', app_name, owner_name);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = app) THEN
    befunde := befunde || pg_catalog.format('%s ist Mitglied einer anderen Rolle', app_name);
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles s
    WHERE (s.rolsuper OR s.rolbypassrls) AND pg_catalog.pg_has_role(app, s.oid, 'MEMBER')
  ) THEN
    befunde := befunde || pg_catalog.format('%s erreicht eine Rolle mit Superuser oder BYPASSRLS', app_name);
  END IF;
  SELECT * INTO r FROM pg_catalog.pg_roles WHERE oid = owner;
  IF r.rolsuper OR r.rolbypassrls THEN
    befunde := befunde || pg_catalog.format('%s ist Superuser oder hat BYPASSRLS', owner_name);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner = app)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = app)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = app)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typowner = app) THEN
    befunde := befunde || pg_catalog.format('%s besitzt Objekte in dieser Datenbank', app_name);
  END IF;

  -- Tabellen -------------------------------------------------------------------
  FOR r IN
    SELECT n.nspname, c.relname, c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity,
           (SELECT count(*) = 1 AND bool_and(
              p.polname = policy_name AND p.polpermissive AND p.polcmd = '*'
              AND p.polroles = ARRAY[0::oid]
              AND pg_get_expr(p.polqual, c.oid) IS NOT DISTINCT FROM tenant_ausdruck
              AND pg_get_expr(p.polwithcheck, c.oid) IS NOT DISTINCT FROM tenant_ausdruck)
            FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid) AS tenant_policy
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg\_toast%'
      AND n.nspname NOT LIKE 'pg\_temp\_%'
    ORDER BY n.nspname, c.relname
  LOOP
    IF r.nspname <> 'public' THEN
      befunde := befunde || pg_catalog.format('Tabelle außerhalb von public: %I.%I', r.nspname, r.relname);
      CONTINUE;
    END IF;
    IF r.relowner <> owner THEN
      befunde := befunde || pg_catalog.format('Tabelle %I gehört nicht %s', r.relname, owner_name);
    END IF;
    IF pg_catalog.has_table_privilege(app, r.oid, 'TRUNCATE')
       OR pg_catalog.has_any_column_privilege(app, r.oid, 'REFERENCES')
       OR pg_catalog.has_table_privilege(app, r.oid, 'TRIGGER') THEN
      befunde := befunde || pg_catalog.format('%s hat TRUNCATE/REFERENCES/TRIGGER auf %I', app_name, r.relname);
    END IF;
    IF r.relname = '_prisma_migrations' THEN
      IF pg_catalog.has_any_column_privilege(app, r.oid, 'SELECT')
         OR pg_catalog.has_any_column_privilege(app, r.oid, 'INSERT')
         OR pg_catalog.has_any_column_privilege(app, r.oid, 'UPDATE')
         OR pg_catalog.has_table_privilege(app, r.oid, 'DELETE') THEN
        befunde := befunde || pg_catalog.format('%s hat Rechte auf dem Migrations-Ledger', app_name);
      END IF;
    ELSIF r.relname = ANY (ohne_tenant) THEN
      -- Genau die genannten Rechte: SELECT, INSERT und UPDATE auch je Spalte.
      FOREACH recht IN ARRAY dml LOOP
        IF (recht = ANY (ohne_tenant_rechte))
           IS DISTINCT FROM (CASE WHEN recht = 'DELETE'
                                  THEN pg_catalog.has_table_privilege(app, r.oid, recht)
                                  ELSE pg_catalog.has_any_column_privilege(app, r.oid, recht) END) THEN
          befunde := befunde || pg_catalog.format('%s hat auf %s nicht genau %s', app_name, r.relname,
            pg_catalog.array_to_string(ohne_tenant_rechte, '/'));
          EXIT;
        END IF;
      END LOOP;
    ELSE
      IF NOT (r.relrowsecurity AND r.relforcerowsecurity) THEN
        befunde := befunde || pg_catalog.format('Tabelle %I ohne ENABLE+FORCE ROW LEVEL SECURITY', r.relname);
      END IF;
      IF NOT r.tenant_policy THEN
        befunde := befunde || pg_catalog.format('Tabelle %I ohne genau die erwartete Policy %s', r.relname, policy_name);
      END IF;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY nur_anhaengen LOOP
    IF pg_catalog.to_regclass(pg_catalog.format('public.%I', t)) IS NULL THEN
      befunde := befunde || pg_catalog.format('Tabelle %s fehlt', t);
    ELSIF pg_catalog.has_any_column_privilege(app, pg_catalog.to_regclass(pg_catalog.format('public.%I', t)), 'UPDATE')
       OR pg_catalog.has_table_privilege(app, pg_catalog.to_regclass(pg_catalog.format('public.%I', t)), 'DELETE') THEN
      befunde := befunde || pg_catalog.format('%s darf %s ändern oder löschen', app_name, t);
    END IF;
  END LOOP;

  -- Schemas und Datenbank --------------------------------------------------------
  IF pg_catalog.has_schema_privilege(app, 'public', 'CREATE') THEN
    befunde := befunde || pg_catalog.format('%s darf im Schema public anlegen', app_name);
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace n, LATERAL pg_catalog.aclexplode(n.nspacl) a
    WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'
  ) THEN
    befunde := befunde || 'PUBLIC darf im Schema public anlegen'::text;
  END IF;
  IF zusatz IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = zusatz AND nspowner = owner) THEN
      befunde := befunde || pg_catalog.format('Schema %s fehlt oder gehört nicht %s', zusatz, owner_name);
    ELSE
      IF pg_catalog.has_schema_privilege(app, zusatz, 'CREATE') THEN
        befunde := befunde || pg_catalog.format('%s darf im Schema %s anlegen', app_name, zusatz);
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_namespace n, LATERAL pg_catalog.aclexplode(n.nspacl) a
        WHERE n.nspname = zusatz AND a.grantee = 0 AND a.privilege_type = 'CREATE'
      ) THEN
        befunde := befunde || pg_catalog.format('PUBLIC darf im Schema %s anlegen', zusatz);
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = zusatz AND p.proowner <> owner
      ) THEN
        befunde := befunde || pg_catalog.format('Funktion im Schema %s gehört nicht %s', zusatz, owner_name);
      END IF;
    END IF;
  END IF;
  IF pg_catalog.has_database_privilege(app, pg_catalog.current_database(), 'TEMPORARY') THEN
    befunde := befunde || pg_catalog.format('%s darf temporäre Tabellen anlegen', app_name);
  END IF;
  IF pg_catalog.has_database_privilege(app, pg_catalog.current_database(), 'CREATE') THEN
    befunde := befunde || pg_catalog.format('%s darf in der Datenbank Schemas anlegen', app_name);
  END IF;
  IF pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CONNECT') THEN
    befunde := befunde || 'PUBLIC darf sich mit der Datenbank verbinden'::text;
  END IF;

  IF pg_catalog.cardinality(befunde) > 0 THEN
    RAISE EXCEPTION 'Prüfung fehlgeschlagen: %', pg_catalog.array_to_string(befunde, '; ');
  END IF;
END
$pruefung$;

\pset tuples_only on
\pset format unaligned
SELECT pg_catalog.format(
  '%s-migrate: Prüfung bestanden (Rollen %s und %s, %s Tabellen mit RLS)',
  :'dienst', :'owner_rolle', :'app_rolle', count(*))
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  AND c.relrowsecurity AND c.relforcerowsecurity;
