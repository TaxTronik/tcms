-- =============================================================================
-- Tax-CMS – Indizes für die Verweise der Feststellung auf Durchführungen.
--
-- Beide Fremdschlüssel auf "Durchfuehrung" (Quelle und Nachkontrolle) hatten
-- keinen Index. Beim Löschen geplanter Durchführungen (Neuplanung) durchsuchte
-- PostgreSQL deshalb je gelöschter Zeile zweimal die ganze Tabelle
-- "Feststellung", bei gehaltenen Sperren. Auch das Detail einer Durchführung
-- und die Gegenzeichnung filtern nach "durchfuehrungId".
--
-- Keine neue Tabelle: RLS, Policy und Grants gelten unverändert.
-- =============================================================================

-- CreateIndex
CREATE INDEX "Feststellung_tenant_id_durchfuehrungId_idx" ON "Feststellung"("tenant_id", "durchfuehrungId");

-- CreateIndex
CREATE INDEX "Feststellung_tenant_id_nachkontrolleId_idx" ON "Feststellung"("tenant_id", "nachkontrolleId");
