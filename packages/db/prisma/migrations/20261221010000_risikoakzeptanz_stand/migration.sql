-- =============================================================================
-- Tax-CMS – Risikostand einer Risikoakzeptanz (Befund 14 der Prüfung vom 21.12.2026).
--
-- Eine Risikoakzeptanz gilt für die Bewertung, die ihr Text nennt. Ob sie
-- überholt ist, folgte bisher aus dem Vergleich zweier Zeitpunkte (Erteilung,
-- Beginn des gültigen Risikostands) und stimmte nicht, wenn eine Neubewertung
-- gleichzeitig mit der Erteilung lief. Die Freigabe hält jetzt den akzeptierten
-- Risikostand fest.
--
-- Altbestand: NULL, dafür gilt weiter der Zeitvergleich. Keine neue Tabelle;
-- RLS, Policy und Grants gelten unverändert. Wie `refId` ohne Fremdschlüssel
-- (Risikostände löscht der Dienst nie).
-- =============================================================================

-- AlterTable
ALTER TABLE "Freigabe" ADD COLUMN "risikoStandId" TEXT;

-- AddCheckConstraint
ALTER TABLE "Freigabe" ADD CONSTRAINT "Freigabe_risikoStandId_check" CHECK ("risikoStandId" IS NULL OR "art" = 'RISIKOAKZEPTANZ');
