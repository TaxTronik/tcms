-- =============================================================================
-- Produktions-Bootstrap (<dienst>-migrate, Schritt 1; Betriebsschnittstelle
-- Stufe 2). Läuft mit psql als Superuser in der Datenbank des Dienstes,
-- aufgerufen von migrate.sh. Gemeinsam für tcms und fibu (vendorte Kopie).
--
-- Die Rollennamen, das Präfix der Umgebung und ein Zusatzschema übergibt
-- migrate.sh als psql-Variablen aus packages/db/dienst.conf. Die Passwörter
-- liest psql selbst aus der Umgebung (`\getenv`), sie stehen weder in einer
-- Kommandozeile noch in dieser Datei. Rollenattribute und Rechte kommen aus
-- derselben Quelle wie in der Entwicklung (`rollen.psql`).
-- =============================================================================

\set ON_ERROR_STOP on
\set VERBOSITY terse
\set SHOW_CONTEXT never

SELECT rolsuper AS lauf_ist_superuser
FROM pg_catalog.pg_roles WHERE rolname = current_user \gset
\if :lauf_ist_superuser
\else
  SELECT pg_catalog.format('DO $kein$ BEGIN RAISE EXCEPTION %L; END $kein$',
    :'umgebung' || '_DB_SUPERUSER_URL verwendet keinen Superuser') \gexec
\endif

-- migrate.sh reicht die Passwörter unter festen Namen weiter (nur in der
-- Umgebung dieses psql-Prozesses).
\getenv owner_passwort LAUF_OWNER_PASSWORT
\getenv app_passwort LAUF_APP_PASSWORT
\ir ../prisma/init/rollen.psql
\unset owner_passwort
\unset app_passwort
