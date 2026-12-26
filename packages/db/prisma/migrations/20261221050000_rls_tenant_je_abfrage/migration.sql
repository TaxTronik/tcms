-- =============================================================================
-- Tax-CMS – RLS ermittelt den Tenant einmal je Abfrage statt je Zeile.
--
-- Die Policy lautete `tenant_id = tcms_aktueller_tenant()`. PostgreSQL setzt die
-- SQL-Funktion in die Abfrage ein und wertet Einstellung, Formprüfung und Cast
-- bei jedem Seq Scan für jede gelesene Zeile neu aus (gemessen rund das
-- Zehnfache der Zeit des Scans). Als Unterabfrage ohne Bezug auf die Zeile
-- rechnet PostgreSQL den Wert einmal je Abfrage (InitPlan); bei Zugriffen über
-- den Index (tenant_id, …) ändert sich nichts.
--
-- Die Schutzwirkung bleibt gleich: derselbe Vergleich in USING und WITH CHECK,
-- ohne gültigen Kontext NULL und damit keine Zeile; ENABLE und FORCE, Befehle
-- (alle), Rollen (PUBLIC) und Grants bleiben unverändert. Betroffen ist jede
-- Tabelle mit der Policy tcms_tenant. Neue Tabellen legen die Policy in dieser
-- Form an; betrieb/pruefung.sql und rls.db.test.ts verlangen sie.
--
-- Sperren: ALTER POLICY sperrt jede Tabelle bis zum Ende der Migration, und der
-- bisherige Dienst läuft beim Rollout weiter. Braucht eine seiner Transaktionen
-- noch eine schon gesperrte Tabelle, verklemmen sich beide (40P01, die Migration
-- bricht ab). Deshalb sperrt die Migration zuerst alle Tabellen: Dauert das
-- Warten auf eine länger als 500 ms, gibt sie alle wieder frei und beginnt neu,
-- höchstens zwei Minuten lang. So gibt immer die Migration nach, bevor PostgreSQL
-- nach deadlock_timeout (Vorgabe 1 s) eine Anfrage des Dienstes abbricht. Nur jeder
-- fünfte Versuch wartet 1,5 s: Einen laufenden Autovacuum beendet PostgreSQL erst,
-- wenn jemand länger als deadlock_timeout auf ihn wartet. "Mandant" und
-- "TcmsProgramm" kommen zuerst: Dort beginnt fast jede Anfrage, neue warten also
-- meist, ohne selbst etwas zu halten.
-- =============================================================================

DO $rls$
DECLARE
  tabellen text;
  t name;
  bis CONSTANT timestamptz := pg_catalog.clock_timestamp() + interval '2 minutes';
  versuch integer := 0;
BEGIN
  SELECT pg_catalog.string_agg(pg_catalog.format('%I', c.relname), ', '
           ORDER BY c.relname NOT IN ('Mandant', 'TcmsProgramm'), c.relname)
    INTO tabellen
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND p.polname = 'tcms_tenant';
  LOOP
    versuch := versuch + 1;
    BEGIN
      PERFORM pg_catalog.set_config('lock_timeout',
        CASE WHEN versuch % 5 = 0 THEN '1500ms' ELSE '500ms' END, true);
      EXECUTE 'LOCK TABLE ' || tabellen || ' IN ACCESS EXCLUSIVE MODE';
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF pg_catalog.clock_timestamp() > bis THEN RAISE; END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + 0.2 * pg_catalog.random());
    END;
  END LOOP;
  FOR t IN
    SELECT c.relname
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND p.polname = 'tcms_tenant'
    ORDER BY c.relname
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER POLICY tcms_tenant ON %I '
      'USING (tenant_id = (SELECT tcms_aktueller_tenant())) '
      'WITH CHECK (tenant_id = (SELECT tcms_aktueller_tenant()))', t);
  END LOOP;
END
$rls$;
