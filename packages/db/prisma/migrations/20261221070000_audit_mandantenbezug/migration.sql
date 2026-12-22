-- =============================================================================
-- Tax-CMS – Mandantenbezug der Audit-Einträge mit Index.
--
-- Der Filter `mandantId` der Audit-Liste (`GET /v1/audit`) nimmt auch Einträge
-- auf, die den Mandanten nur im Detail nennen (`detail.mandantId`, z. B.
-- Kontaktrollen vor dem Einrichten eines Programms). Dieser eine Zweig hatte
-- keinen Index; damit las jede Seite das Audit des ganzen Tenants (gemessen mit
-- 386 000 Einträgen: 0,9 s und 388 000 Blöcke für 77 Treffer, danach 1 ms und
-- 17 Blöcke).
--
-- Eine gespeicherte, generierte Spalte statt eines Ausdrucksindex: `->>` und
-- der JSON-Pfadfilter sind nicht LEAKPROOF, unter RLS nutzt PostgreSQL dafür
-- keinen Index (wie Migration 20261117070000). Sie leitet sich nur aus `detail`
-- ab – Hash und Kettenprüfung bleiben unverändert, schreiben kann sie niemand.
--
-- Keine neue Tabelle: RLS, Policy und Grants (tcms_app nur SELECT/INSERT)
-- gelten unverändert. Das Hinzufügen schreibt die Tabelle einmal neu (Sperre
-- für die Dauer der Migration).
-- =============================================================================

-- AlterTable
ALTER TABLE "AuditEvent"
  ADD COLUMN "detailMandantId" TEXT GENERATED ALWAYS AS ("detail" ->> 'mandantId') STORED;

-- CreateIndex (Teilindex: nur Einträge mit Bezug)
CREATE INDEX "AuditEvent_tenant_id_detailMandantId_idx"
  ON "AuditEvent"("tenant_id", "detailMandantId")
  WHERE "detailMandantId" IS NOT NULL;
