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
-- =============================================================================

DO $rls$
DECLARE
  t name;
BEGIN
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
