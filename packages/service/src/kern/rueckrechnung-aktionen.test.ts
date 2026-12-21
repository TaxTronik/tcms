// =============================================================================
// Jede Audit-Aktion des Dienstes ist für den Rückblick eingeordnet (statisch):
// entweder rechnet kern/rueckrechnung.ts sie zurück (`AKTIONEN`), oder die Liste
// hier nennt, warum das nicht nötig ist. Eine neue Aktion, die einen Zustand ohne
// Zeitpunkt überschreibt, fällt sonst erst an veränderten früheren Stichtagen auf.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AKTIONEN } from './rueckrechnung';

/** Grund → Aktionen, die `ladeSpaetereEintraege` nicht lädt. */
const OHNE_RUECKRECHNUNG: Record<string, readonly string[]> = {
  'legt Zeilen mit eigenem Zeitpunkt an (Anlage, Erfassung, Gültigkeit)': [
    'tcms.beschreibung.version_angelegt',
    'tcms.durchfuehrung.ausserplanmaessig',
    'tcms.durchfuehrung.nachtrag_angelegt',
    'tcms.ereignis.angelegt',
    'tcms.ereignis.erfasst',
    'tcms.ereignis.gemeldet',
    'tcms.feststellung.erfasst',
    'tcms.kontrolle.angelegt',
    'tcms.laender.land_hinzugefuegt',
    'tcms.laender.stand_erfasst',
    'tcms.mandant.angelegt',
    'tcms.massnahme.angelegt',
    'tcms.programm.angelegt',
    'tcms.programm.version1_angelegt',
    'tcms.risiko.abgelehnt',
    'tcms.ziel.angelegt',
  ],
  'setzt einen Zeitpunkt an der Zeile, aus dem der Stand folgt': [
    'tcms.beschreibung.freigabe_angefordert',
    'tcms.beschreibung.freigegeben',
    'tcms.beschreibung.review_abgeschlossen',
    'tcms.ereignis.in_triage',
    'tcms.feststellung.geschlossen',
    'tcms.freigabe.erteilt',
    'tcms.freigabe.kenntnisnahme',
    'tcms.massnahme.erledigt',
    'tcms.risiko.akzeptanz_angefordert',
    'tcms.risiko.akzeptanz_zurueckgezogen',
    'tcms.risiko.uebersteuerung_abgelehnt',
    'tcms.risiko.uebersteuerung_aufgehoben',
    'tcms.risiko.uebersteuerung_beantragt',
    'tcms.risiko.uebersteuerung_freigegeben',
    'tcms.risiko.uebersteuerung_zurueckgezogen',
    'tcms.ziele.freigegeben',
  ],
  'versionierter Stand (gueltigAb/gueltigBis)': [
    'tcms.kontrolle.abweichung_abgelehnt',
    'tcms.kontrolle.abweichung_aufgehoben',
    'tcms.kontrolle.abweichung_beantragt',
    'tcms.kontrolle.abweichung_freigegeben',
    'tcms.kontrolle.abweichung_zurueckgezogen',
    'tcms.kontrolle.design',
    'tcms.kontrolle.frequenz_geaendert',
    'tcms.kontrolle.zustaendigkeit',
    'tcms.profil.geaendert',
  ],
  'Zeitpunkte an der Zeile, Einzelheiten rechnet das Detail aus seinen eigenen Einträgen zurück': [
    'tcms.durchfuehrung.begonnen',
    'tcms.durchfuehrung.eingereicht',
    'tcms.durchfuehrung.entfallen',
    'tcms.durchfuehrung.entfallen_abgelehnt',
    'tcms.durchfuehrung.entfallen_beantragt',
    'tcms.durchfuehrung.gegengezeichnet',
    'tcms.durchfuehrung.gespeichert',
    'tcms.durchfuehrung.mandant_bestaetigt',
    'tcms.durchfuehrung.nachweis_entfernt',
    'tcms.durchfuehrung.nachweis_hochgeladen',
    'tcms.durchfuehrung.zurueckgewiesen',
    'tcms.feststellung.erklaerung',
    'tcms.feststellung.nachkontrolle',
    'tcms.feststellung.vertraulich',
  ],
  'eigene Regel: Empfänger zum Stichtag (kern/empfaenger.ts)': ['tcms.freigabe.neu_adressiert'],
  'Sammel- oder Begleiteintrag: der Zustand steht in einem eigenen Eintrag oder am neuen Risiko': [
    'tcms.durchfuehrungen.neu_geplant',
    'tcms.kontrolle.risiko_verknuepft',
  ],
  'bewusst heutiger Wert (Vertrag): Kennzeichen, Rollen, Stammdaten, Text eines Entwurfs': [
    'tcms.beschreibung.abschnitt_geaendert',
    'tcms.kontakt.rollen_gesetzt',
    'tcms.mandant.aktualisiert',
    'tcms.risiko.neu_bewerten_markiert',
    'tcms.risiko.markierung_aufgehoben',
  ],
  'kein Zustand eines historischen Lesepfads (Codes, Zustellung, Einrichtungsentwurf)': [
    'tcms.freigabe.code_angefordert',
    'tcms.freigabe.code_falsch',
    'tcms.freigabe.code_gesperrt',
    'tcms.nachricht.abgerufen',
    'tcms.nachricht.unzustellbar',
    'tcms.nachricht.verworfen',
    'tcms.nachricht.zugestellt',
    'tcms.setup.entwurf_gespeichert',
  ],
};

const QUELLE = join(dirname(fileURLToPath(import.meta.url)), '..');

function aktionenImDienst(): Set<string> {
  const gefunden = new Set<string>();
  for (const datei of readdirSync(QUELLE, { recursive: true, encoding: 'utf8' })) {
    if (!datei.endsWith('.ts') || /__tests__|\.test\.ts$|testhilfe/.test(datei)) continue;
    const text = readFileSync(join(QUELLE, datei), 'utf8');
    for (const [, a] of text.matchAll(/['"`](tcms\.[a-z0-9_]+\.[a-z0-9_]*[a-z0-9])['"`]/g))
      gefunden.add(a!);
  }
  return gefunden;
}

describe('Audit-Aktionen und Rückblick (statisch)', () => {
  const imDienst = aktionenImDienst();
  const ohne = Object.values(OHNE_RUECKRECHNUNG).flat();

  it('jede Aktion ist genau einmal eingeordnet', () => {
    const eingeordnet = [...AKTIONEN, ...ohne];
    expect(imDienst.size).toBeGreaterThan(50);
    expect([...imDienst].filter((a) => !eingeordnet.includes(a))).toEqual([]);
    expect(eingeordnet.filter((a, i) => eingeordnet.indexOf(a) !== i)).toEqual([]);
  });

  it('keine Einordnung ohne Aktion im Dienst', () => {
    expect([...AKTIONEN, ...ohne].filter((a) => !imDienst.has(a))).toEqual([]);
  });
});
