// =============================================================================
// Lesbare Bezeichnungen der Audit-Aktionen (Audit-Log, Historien der Risiken
// und Kontrollen). Eine neue Aktion des Dienstes braucht hier einen Eintrag;
// `bezeichnungen.test.ts` hält beide gleich. Ohne I/O.
// =============================================================================

export const AUDIT_AKTIONEN: Readonly<Record<string, string>> = {
  'tcms.beschreibung.abgeloest': 'CMS-Beschreibung durch neue Version abgelöst',
  'tcms.beschreibung.abschnitt_geaendert': 'Abschnitt der CMS-Beschreibung geändert',
  'tcms.beschreibung.freigabe_angefordert': 'Freigabe der CMS-Beschreibung angefordert',
  'tcms.beschreibung.freigabe_zurueckgezogen':
    'Freigabe der CMS-Beschreibung zurückgezogen (neuere Version)',
  'tcms.beschreibung.freigegeben': 'CMS-Beschreibung freigegeben',
  'tcms.beschreibung.review_abgeschlossen': 'Kanzlei-Review der CMS-Beschreibung abgeschlossen',
  'tcms.beschreibung.review_angefordert': 'Kanzlei-Review der CMS-Beschreibung angefordert',
  'tcms.beschreibung.review_zurueckgewiesen': 'CMS-Beschreibung aus dem Review zurückgewiesen',
  'tcms.beschreibung.version_angelegt': 'Neue Version der CMS-Beschreibung angelegt',
  'tcms.durchfuehrung.ausserplanmaessig': 'Außerplanmäßige Durchführung angelegt',
  'tcms.durchfuehrung.begonnen': 'Durchführung begonnen',
  'tcms.durchfuehrung.eingereicht': 'Durchführung zur Gegenzeichnung eingereicht',
  'tcms.durchfuehrung.entfallen': 'Entfallen der Durchführung freigegeben',
  'tcms.durchfuehrung.entfallen_abgelehnt':
    'Entfallen der Durchführung abgelehnt oder zurückgezogen',
  'tcms.durchfuehrung.entfallen_beantragt': 'Entfallen der Durchführung beantragt',
  'tcms.durchfuehrung.gegengezeichnet': 'Durchführung gegengezeichnet und abgeschlossen',
  'tcms.durchfuehrung.gespeichert': 'Entwurf der Durchführung gespeichert',
  'tcms.durchfuehrung.mandant_bestaetigt':
    'Vollständigkeit bestätigt (zweite Person beim Mandanten)',
  'tcms.durchfuehrung.nachtrag_angelegt': 'Nachtrag zur Durchführung angelegt',
  'tcms.durchfuehrung.nachweis_entfernt': 'Nachweis entfernt',
  'tcms.durchfuehrung.nachweis_hochgeladen': 'Nachweis hochgeladen',
  'tcms.durchfuehrung.zurueckgewiesen': 'Durchführung zurückgewiesen',
  'tcms.durchfuehrungen.neu_geplant': 'Durchführungen nach Risikoaufnahme neu geplant',
  'tcms.ereignis.abgeschlossen': 'Ereignis abgeschlossen',
  'tcms.ereignis.angelegt': 'Ereignis angelegt',
  'tcms.ereignis.erfasst': 'Ereignis manuell erfasst',
  'tcms.ereignis.erledigt': 'Ereignis durch Neubewertung erledigt',
  'tcms.ereignis.folge_angelegt': 'Folge des Ereignisses angelegt',
  'tcms.ereignis.folge_erledigt': 'Folge des Ereignisses erledigt',
  'tcms.ereignis.folge_hinzugefuegt': 'Folge des Ereignisses vorgeschlagen',
  'tcms.ereignis.folge_verworfen': 'Folge des Ereignisses verworfen',
  'tcms.ereignis.gemeldet': 'Ereignis im Portal gemeldet',
  'tcms.ereignis.in_triage': 'Ereignis in Prüfung genommen',
  'tcms.ereignis.verwerfen_abgelehnt': 'Verwerfen des Ereignisses abgelehnt oder zurückgezogen',
  'tcms.ereignis.verwerfen_beantragt': 'Verwerfen des Ereignisses beantragt',
  'tcms.ereignis.verwerfen_bestaetigt': 'Ereignis verworfen (zweite Person)',
  'tcms.feststellung.erfasst': 'Feststellung erfasst',
  'tcms.feststellung.erklaerung': 'Betroffene Erklärung erfasst',
  'tcms.feststellung.geschlossen': 'Feststellung geschlossen',
  'tcms.feststellung.nachkontrolle': 'Nachkontrolle angelegt',
  'tcms.feststellung.p153_entschieden': '§-153-Würdigung dokumentiert',
  'tcms.feststellung.status': 'Status der Feststellung geändert',
  'tcms.feststellung.vertraulich': 'Vertraulichkeit der Feststellung geändert',
  'tcms.feststellung.verwerfen_abgelehnt':
    'Verwerfen der Feststellung abgelehnt oder zurückgezogen',
  'tcms.feststellung.verwerfen_beantragt': 'Verwerfen der Feststellung beantragt',
  'tcms.feststellung.verwerfen_bestaetigt': 'Feststellung verworfen (zweite Person)',
  'tcms.feststellung.wuerdigung': 'Würdigungsangaben der Feststellung aktualisiert',
  'tcms.freigabe.code_angefordert': 'Bestätigungscode angefordert',
  'tcms.freigabe.code_falsch': 'Falscher Bestätigungscode eingegeben',
  'tcms.freigabe.code_gesperrt': 'Bestätigungscode nach Fehlversuchen gesperrt',
  'tcms.freigabe.erteilt': 'Freigabe mit E-Mail-Code erteilt',
  'tcms.freigabe.kenntnisnahme': 'Kenntnisnahme bestätigt',
  'tcms.freigabe.neu_adressiert': 'Freigabe neu adressiert',
  'tcms.kontakt.rollen_gesetzt': 'Rollen eines Mandantenkontakts gesetzt',
  'tcms.kontrolle.abweichung_abgelehnt': 'Frequenzabweichung abgelehnt',
  'tcms.kontrolle.abweichung_aufgehoben': 'Frequenzabweichung aufgehoben',
  'tcms.kontrolle.abweichung_beantragt': 'Frequenzabweichung beantragt',
  'tcms.kontrolle.abweichung_freigegeben': 'Frequenzabweichung freigegeben (Vier-Augen)',
  'tcms.kontrolle.abweichung_zurueckgezogen': 'Antrag auf Frequenzabweichung zurückgezogen',
  'tcms.kontrolle.angelegt': 'Kontrolle angelegt',
  'tcms.kontrolle.design': 'Designbeurteilung erfasst',
  'tcms.kontrolle.frequenz_geaendert': 'Frequenz geändert (Ableitung)',
  'tcms.kontrolle.neu_geplant': 'Künftige Durchführungen neu geplant',
  'tcms.kontrolle.risiko_verknuepft': 'Kontrolle mit Risiko verknüpft',
  'tcms.kontrolle.zustaendigkeit': 'Zuständigkeiten geändert',
  'tcms.laender.land_hinzugefuegt': 'Land im Länder-Monitor hinzugefügt',
  'tcms.laender.stand_erfasst': 'Länderstand erfasst',
  'tcms.mandant.aktualisiert': 'Mandantendaten aktualisiert',
  'tcms.mandant.angelegt': 'Mandant angelegt',
  'tcms.massnahme.angelegt': 'Maßnahme angelegt',
  'tcms.massnahme.erledigt': 'Maßnahme erledigt',
  'tcms.nachricht.abgerufen': 'Nachrichten abgerufen',
  'tcms.nachricht.unzustellbar': 'Nachricht als unzustellbar gemeldet',
  'tcms.nachricht.verworfen': 'Nachricht verworfen (nicht mehr gültig)',
  'tcms.nachricht.zugestellt': 'Nachricht zugestellt',
  'tcms.profil.geaendert': 'Geschäftsprofil geändert',
  'tcms.programm.angelegt': 'Einrichtung des Tax-CMS begonnen',
  'tcms.programm.version1_angelegt': 'Version 1 des Tax-CMS angelegt',
  'tcms.programm.zeitraum_fortgesetzt': 'Wirksamkeitszeitraum fortgesetzt',
  'tcms.risiko.abgelehnt': 'Vorschlag abgelehnt',
  'tcms.risiko.akzeptanz_angefordert': 'Risikoakzeptanz beim Mandanten angefordert',
  'tcms.risiko.akzeptanz_zurueckgezogen': 'Risikoakzeptanz nach Neubewertung zurückgezogen',
  'tcms.risiko.aufgenommen': 'Risiko aufgenommen',
  'tcms.risiko.bewertung_bestaetigt': 'Bewertung bestätigt (unverändert)',
  'tcms.risiko.freigegeben': 'Bewertung freigegeben (Vier-Augen)',
  'tcms.risiko.markierung_aufgehoben': 'Markierung „neu bewerten“ aufgehoben (ohne Neubewertung)',
  'tcms.risiko.neu_bewerten_markiert': 'Zur Neubewertung markiert',
  'tcms.risiko.neu_bewertet': 'Risiko neu bewertet',
  'tcms.risiko.uebersteuerung_abgelehnt': 'Übersteuerung abgelehnt',
  'tcms.risiko.uebersteuerung_aufgehoben': 'Übersteuerung aufgehoben',
  'tcms.risiko.uebersteuerung_beantragt': 'Übersteuerung beantragt',
  'tcms.risiko.uebersteuerung_freigegeben': 'Übersteuerung freigegeben',
  'tcms.risiko.uebersteuerung_zurueckgezogen': 'Antrag auf Übersteuerung zurückgezogen',
  'tcms.risiko.zur_freigabe': 'Bewertung zur Freigabe eingereicht',
  'tcms.risiko.zurueckgewiesen': 'Freigabe der Bewertung zurückgewiesen',
  'tcms.setup.entwurf_gespeichert': 'Entwurf der Einrichtung gespeichert',
  'tcms.ziel.angelegt': 'Compliance-Ziel angelegt',
  'tcms.ziele.freigabe_angefordert': 'Freigabe der Compliance-Ziele angefordert',
  'tcms.ziele.freigegeben': 'Compliance-Ziele freigegeben',
};

/**
 * Aktionen, die der Dienst nicht mehr schreibt, die aber im Audit stehen (es
 * wird nie geändert): Altbestand des Dienstes und Sammeleinträge des Seeds.
 */
export const FRUEHERE_AKTIONEN: Readonly<Record<string, string>> = {
  'tcms.kontrollen.design': 'Designbeurteilungen erfasst',
  'tcms.laender.erfasst': 'Länderstände erfasst',
  'tcms.risiken.freigegeben': 'Bewertungen freigegeben',
  // Hieß bis Befund 8 so, auch wenn nur die Markierung aufgehoben wurde.
  'tcms.risiko.neubewertung_erledigt': 'Folge „Risiko neu bewerten“ erledigt',
  'tcms.risiko.uebernommen': 'Risiko übernommen',
};

/** Bezeichnung einer Audit-Aktion; eine unbekannte erscheint mit ihrem Code. */
export function auditBezeichnung(aktion: string): string {
  for (const liste of [AUDIT_AKTIONEN, FRUEHERE_AKTIONEN])
    if (Object.hasOwn(liste, aktion)) return liste[aktion]!;
  return aktion;
}
