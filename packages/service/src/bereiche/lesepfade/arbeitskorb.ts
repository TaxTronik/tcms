// =============================================================================
// Arbeitskorb (`POST /v1/arbeitskorb`): eigene Aufgaben der Person über die
// von der kanzleikonsole bestätigten Mandanten. Quelle sind die offenen
// Vorgänge je Mandant (`jeAufgabenKontext`), die sofort zu Zeilen werden; was
// ein Zusatzfeld braucht (Antragsteller von Frequenzabweichungen und
// Verwerfen-Anträgen, Beteiligte eingereichter Durchführungen, Entfallen), wird
// vorgemerkt und danach in je einer Abfrage ergänzt, nur für Programme der
// geladenen Mandanten. Kein Kontext bleibt im Speicher. Rechte wie die
// Operationen: Gegenzeichnung über `durchfuehrungsRechte`, Frequenzabweichung
// über `antragDerAbweichung`, Verwerfen einer Feststellung über
// `kannVerwerfenBestaetigen` und eines Ereignisses über `hindernisEreignis`. Zuständigkeit: eigene Zuweisung an Objekten oder
// `bt`/`hb` aus der Liste. Keine Leistungsvergleiche – nur die eigenen
// Aufgaben; Personen nur als IDs.
// =============================================================================

import {
  ArbeitskorbAntwortSchema,
  type Akteur,
  type ArbeitskorbAntwort,
  type MandantenListe,
} from '@tcms/contract';
import {
  frequenzLabel,
  isoDatum,
  KLASSE_LABEL,
  tageZwischen,
  type AnzeigeStatus,
  type DurchfuehrungStatus,
} from '@tcms/domain';
import { antragDerAbweichung } from '../../kern/abweichung';
import { gruppiere } from '../../kern/gruppen';
import { VORLAUF_TAGE } from '../../kern/kontext-rohdaten';
import { jeAufgabenKontext, type AufgabenKontext } from '../../kern/kontext-ueberblick';
import { periodeFuerKanzlei } from '../../kern/nachkontrolle-label';
import { zaehleNachweise } from '../../kern/nachweis-zahl';
import { heuteDatum } from '../../kern/zeit';
import type { DienstKontext } from '../../kontext';
import {
  gleicheId,
  istBerufstraeger,
  kannBearbeiten,
  kannVerwerfenBestaetigen,
  kannWuerdigen,
  liestAlleVertraulichen,
  zweitePerson,
} from '../../rechte';
import { ladeBeteiligteJe } from '../durchfuehrung/lage';
import { durchfuehrungsRechte } from '../durchfuehrung/rechte';
import { folgenMitWirkung, hindernisEreignis } from '../feststellungen-ereignisse/ereignisse';
import { langeAntwortNach } from './hilfen';
import { zugaengeAusListe } from './zugang';

type Korb = ArbeitskorbAntwort;
/** Interne Zeilen mit `Date`; `alsJson` bildet sie in die Antwort ab. */
interface KorbRoh {
  durchfuehrungen: (Omit<Korb['durchfuehrungen'][number], 'faelligAm'> & { faelligAm: Date })[];
  gegenzeichnungen: (Omit<Korb['gegenzeichnungen'][number], 'faelligAm' | 'eingereichtAm'> & {
    faelligAm: Date;
    eingereichtAm: Date | null;
  })[];
  vierAugen: (Omit<Korb['vierAugen'][number], 'beantragtAm'> & { beantragtAm: Date | null })[];
  p153: (Omit<Korb['p153'][number], 'erfasstAm'> & { erfasstAm: Date })[];
  p153BeiAnderen: Korb['p153BeiAnderen'];
  ereignisse: (Omit<Korb['ereignisse'][number], 'gemeldetAm'> & { gemeldetAm: Date })[];
  beschreibungen: (Omit<Korb['beschreibungen'][number], 'angefordertAm'> & {
    angefordertAm: Date | null;
  })[];
  mandantenZustaendig: number;
}

const OFFEN_ODER_FAELLIG: readonly AnzeigeStatus[] = [
  'FAELLIG',
  'IN_DURCHFUEHRUNG',
  'ZURUECKGEWIESEN',
  'UEBERFAELLIG',
];

type Kanzleiperson = Extract<Akteur, { art: 'KANZLEI' }>;

/** Vier-Augen-Vorgänge eines Mandanten, bis die Zusatzfelder geladen sind. */
interface Vorgemerkt {
  mandant: { id: string; name: string };
  nutzer: Kanzleiperson;
  programmId: string;
  /** Zuständig und mit Bearbeitungsrecht: sieht Anträge anderer Personen. */
  bestaetigt: boolean;
  risiken: AufgabenKontext['risiken'];
  abweichungen: AufgabenKontext['kontrollen'];
}

/** Eingereichte Durchführung, die der Person zugewiesen ist oder in ihrer Zuständigkeit liegt. */
interface Eingereicht {
  mandant: { id: string; name: string };
  nutzer: Kanzleiperson;
  d: AufgabenKontext['durchfuehrungen'][number];
  kontrolle: AufgabenKontext['kontrollen'][number];
}

/** Arbeitskorb über die bestätigten Mandanten (nur Kanzleipersonen). */
export async function ladeArbeitskorb(
  ctx: DienstKontext,
  eingabe: MandantenListe,
): Promise<ArbeitskorbAntwort> {
  const zugaenge = zugaengeAusListe(ctx.akteur, eingabe);
  const heute = heuteDatum(ctx.uhr);
  const korb: KorbRoh = {
    durchfuehrungen: [],
    gegenzeichnungen: [],
    vierAugen: [],
    p153: [],
    p153BeiAnderen: { anzahl: 0, mandantIds: [] },
    ereignisse: [],
    beschreibungen: [],
    mandantenZustaendig: 0,
  };
  const vorgemerkt: Vorgemerkt[] = [];
  const eingereicht: Eingereicht[] = [];
  await jeAufgabenKontext(ctx, zugaenge, (k, nutzer) => {
    if (!k.programm || nutzer.art !== 'KANZLEI' || !nutzer.mandant) return;
    eingereicht.push(...eingereichteFuer(k, nutzer));
    vorgemerkt.push(merkeVor(k, nutzer, k.programm.id));
    nimmAuf(korb, k, nutzer, heute);
  });

  await ergaenzeGegenzeichnungen(ctx, korb, eingereicht, heute);
  await ergaenzeVierAugen(ctx, korb, vorgemerkt);
  const nachweiseJe = await zaehleNachweise(
    ctx.tx,
    [...korb.durchfuehrungen, ...korb.gegenzeichnungen].map((d) => d.id),
  );
  for (const d of [...korb.durchfuehrungen, ...korb.gegenzeichnungen])
    d.nachweise = nachweiseJe.get(d.id) ?? 0;

  korb.durchfuehrungen.sort(
    (a, b) =>
      rang(a.anzeige) - rang(b.anzeige) ||
      a.faelligAm.getTime() - b.faelligAm.getTime() ||
      a.code.localeCompare(b.code),
  );
  korb.gegenzeichnungen.sort(
    (a, b) => (a.eingereichtAm?.getTime() ?? 0) - (b.eingereichtAm?.getTime() ?? 0),
  );
  korb.p153.sort((a, b) => a.erfasstAm.getTime() - b.erfasstAm.getTime());
  korb.ereignisse.sort((a, b) => a.gemeldetAm.getTime() - b.gemeldetAm.getTime());
  return langeAntwortNach(ArbeitskorbAntwortSchema, 'ladeArbeitskorb', {
    heute: isoDatum(heute),
    ...korb,
  });
}

const RANG: Partial<Record<AnzeigeStatus, number>> = {
  UEBERFAELLIG: 0,
  ZURUECKGEWIESEN: 1,
  IN_DURCHFUEHRUNG: 2,
  FAELLIG: 3,
};
const rang = (a: AnzeigeStatus) => RANG[a] ?? 4;

const mandantKurz = (c: AufgabenKontext) => ({ id: c.mandant.id, name: c.mandant.name });

const istZustaendig = (nutzer: Kanzleiperson) =>
  !!nutzer.mandant && (nutzer.mandant.zustaendigBerufstraeger || nutzer.mandant.hauptbearbeitung);

/** Aufgaben eines Mandanten, die ohne Zusatzfelder feststehen. */
function nimmAuf(korb: KorbRoh, c: AufgabenKontext, nutzer: Kanzleiperson, heute: Date): void {
  const mandant = mandantKurz(c);
  const zustaendig = istZustaendig(nutzer);
  if (zustaendig) korb.mandantenZustaendig++;

  // ---- Durchführungen, für die die Person verantwortlich ist ----
  for (const d of c.durchfuehrungen) {
    if (!gleicheId(d.durchgefuehrtVon ?? d.durchfuehrendId, nutzer.id)) continue;
    const tage = tageZwischen(heute, d.faelligAm);
    const relevant =
      OFFEN_ODER_FAELLIG.includes(d.anzeige) || (d.anzeige === 'GEPLANT' && tage <= VORLAUF_TAGE);
    if (!relevant) continue;
    korb.durchfuehrungen.push({
      mandant,
      id: d.id,
      code: d.code,
      titel: d.titel,
      periode: periodeFuerKanzlei(d),
      faelligAm: d.faelligAm,
      tage,
      anzeige: d.anzeige,
      schluessel: d.schluessel,
      nachweise: 0,
      mindestNachweise: d.mindestNachweise,
    });
  }

  // ---- §-153-Würdigungen ----
  // Nur lesbare Feststellungen (RT-01): Maskierte tragen keine Steuerwirkung.
  // Wer zuständig ist (BT oder Hauptbearbeitung), gehört ohnehin zum Kreis
  // der Beteiligten (`kannVertraulichLesen`) und sieht alle, ebenso die
  // Kanzleileitung (tcms-s12).
  const p153 = c.feststellungen.flatMap((f) => (!f.maskiert && f.p153Offen ? [f] : []));
  if (p153.length > 0) {
    if (kannWuerdigen(nutzer, mandant.id) && zustaendig) {
      for (const f of p153) {
        korb.p153.push({
          mandant,
          id: f.id,
          nummer: f.nummer,
          titel: f.titel,
          schwere: f.schwere,
          auswirkung: f.auswirkung,
          vertraulich: f.vertraulich,
          erfasstAm: f.erfasstAm,
        });
      }
    } else if (zustaendig) {
      korb.p153BeiAnderen.anzahl += p153.length;
      korb.p153BeiAnderen.mandantIds.push(mandant.id);
    }
  }

  // ---- Neue Ereignisse ----
  if (zustaendig) {
    for (const e of c.ereignisse) {
      if (e.status !== 'NEU') continue;
      korb.ereignisse.push({
        mandant,
        id: e.id,
        nummer: e.nummer,
        typ: e.typ,
        titel: e.titel,
        quelle: e.quelle,
        gemeldetVon: e.gemeldetVon,
        gemeldetAm: e.gemeldetAm,
      });
    }
  }

  // ---- Beschreibungen im Kanzlei-Review ----
  if (zustaendig && kannBearbeiten(nutzer, mandant.id)) {
    for (const b of c.beschreibungen) {
      if (b.status !== 'KANZLEI_REVIEW') continue;
      if (gleicheId(b.reviewAngefordertVon, nutzer.id)) continue;
      korb.beschreibungen.push({
        mandant,
        id: b.id,
        nummer: b.nummer,
        angefordertVon: b.reviewAngefordertVon,
        angefordertAm: b.reviewAngefordertAm,
      });
    }
  }
}

/** Eingereichte Durchführungen, die der Person zugewiesen sind oder bei ihr als zuständiger BT liegen. */
function eingereichteFuer(c: AufgabenKontext, nutzer: Kanzleiperson): Eingereicht[] {
  const alsBt = istBerufstraeger(nutzer) && istZustaendig(nutzer);
  const offen = c.durchfuehrungen.filter((d) => d.anzeige === 'ZUR_GEGENZEICHNUNG');
  if (offen.length === 0) return [];
  const kontrolleJe = new Map(c.kontrollen.map((x) => [x.id, x]));
  const mandant = mandantKurz(c);
  return offen.flatMap((d) => {
    const kontrolle = kontrolleJe.get(d.kontrolleId);
    return kontrolle && (alsBt || gleicheId(kontrolle.gegenzeichnerId, nutzer.id))
      ? [{ mandant, nutzer, d, kontrolle }]
      : [];
  });
}

/**
 * Gegenzeichnungen, die die Person leisten darf: Recht wie die Operation
 * (`durchfuehrungsRechte`, auch Vier-Augen gegen alle Beteiligten).
 */
async function ergaenzeGegenzeichnungen(
  ctx: DienstKontext,
  korb: KorbRoh,
  eingereicht: readonly Eingereicht[],
  heute: Date,
): Promise<void> {
  const beteiligteJe = await ladeBeteiligteJe(
    ctx.tx,
    eingereicht.map((e) => e.d),
  );
  for (const { mandant, nutzer, d, kontrolle } of eingereicht) {
    const rechte = durchfuehrungsRechte({
      akteur: nutzer,
      rollen: [],
      mandantId: mandant.id,
      historisch: false,
      status: d.status as DurchfuehrungStatus,
      anzeige: d.anzeige,
      periodeBis: d.periodeBis,
      zustaendigkeit: {
        partei: kontrolle.partei,
        durchfuehrendId: kontrolle.durchfuehrendId,
        vertretungId: kontrolle.vertretungId,
        gegenzeichnerId: kontrolle.gegenzeichnerId,
        gegenzeichnungMandant: kontrolle.gegenzeichnungMandant,
      },
      durchgefuehrtVon: d.durchgefuehrtVon,
      mandantBestaetigtVon: d.mandantBestaetigtVon,
      // Entfallen-Anträge bestimmen nur die Entfallen-Rechte, nicht die Gegenzeichnung.
      entfallenBegruendung: null,
      entfallenVon: null,
      // Bestimmt nur das Recht auf einen Nachtrag; eingereichte haben keinen.
      nachtrag: null,
      beteiligte: beteiligteJe.get(d.id) ?? [],
    });
    if (!rechte.gegenzeichnen.erlaubt) continue;
    korb.gegenzeichnungen.push({
      mandant,
      id: d.id,
      code: d.code,
      titel: d.titel,
      periode: periodeFuerKanzlei(d),
      faelligAm: d.faelligAm,
      tage: tageZwischen(heute, d.faelligAm),
      anzeige: d.anzeige,
      schluessel: d.schluessel,
      nachweise: 0,
      mindestNachweise: d.mindestNachweise,
      durchgefuehrtVon: d.durchgefuehrtVon,
      eingereichtAm: d.eingereichtAm,
    });
  }
}

function merkeVor(c: AufgabenKontext, nutzer: Kanzleiperson, programmId: string): Vorgemerkt {
  const bestaetigt = istZustaendig(nutzer) && kannBearbeiten(nutzer, c.mandant.id);
  return {
    mandant: mandantKurz(c),
    nutzer,
    programmId,
    bestaetigt,
    risiken: bestaetigt
      ? c.risiken.filter(
          (r) =>
            r.freigabe === 'ZUR_FREIGABE' ||
            r.uebersteuerungen.some((u) => u.status === 'BEANTRAGT'),
        )
      : [],
    abweichungen: bestaetigt
      ? c.kontrollen.filter((x) => x.abweichung && !x.abweichung.freigegebenVon)
      : [],
  };
}

/** Offene Ereignisse mit Antrag auf Verwerfen, Folgen mit `wirkung` (zwei Abfragen für alle). */
async function verwerfbareEreignisse(ctx: DienstKontext, programmIds: readonly string[]) {
  if (programmIds.length === 0) return [];
  const liste = await ctx.tx.ereignis.findMany({
    where: {
      programmId: { in: [...programmIds] },
      verwerfenBegruendung: { not: null },
      status: { notIn: ['ERLEDIGT', 'VERWORFEN'] },
    },
    select: {
      id: true,
      programmId: true,
      nummer: true,
      titel: true,
      status: true,
      verwerfenBegruendung: true,
      verwerfenBeantragtVon: true,
      folgen: {
        select: { ereignisId: true, art: true, status: true, objektId: true },
        orderBy: { id: 'asc' },
      },
    },
    orderBy: [{ nummer: 'asc' }, { id: 'asc' }],
  });
  const folgenJe = gruppiere(
    await folgenMitWirkung(
      ctx.tx,
      liste.flatMap((e) => e.folgen),
    ),
    (f) => f.ereignisId,
  );
  return liste.map((e) => ({ ...e, folgen: folgenJe.get(e.id) ?? [] }));
}

/** Vier-Augen-Bestätigungen (zweite Person) je Mandant in der Reihenfolge der Mandanten. */
async function ergaenzeVierAugen(
  ctx: DienstKontext,
  korb: KorbRoh,
  alle: readonly Vorgemerkt[],
): Promise<void> {
  const vorgemerkt = alle.filter((v) => v.bestaetigt);
  const programmIds = vorgemerkt.map((v) => v.programmId);
  const abweichungsKontrollIds = vorgemerkt.flatMap((v) => v.abweichungen.map((x) => x.id));
  const abweichungsStaende = abweichungsKontrollIds.length
    ? await ctx.tx.kontrolleStand.findMany({
        where: { kontrolleId: { in: abweichungsKontrollIds } },
        orderBy: [{ version: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          kontrolleId: true,
          version: true,
          gueltigAb: true,
          erstelltVon: true,
          abweichungTurnus: true,
          abweichungAnlass: true,
          abweichungBegruendung: true,
          abweichungFreigegebenVon: true,
        },
      })
    : [];
  const verwerfen = programmIds.length
    ? await ctx.tx.feststellung.findMany({
        where: {
          programmId: { in: programmIds },
          verwerfenBeantragtVon: { not: null },
          verwerfenBestaetigtVon: null,
          // Nur offene Feststellungen: auf geschlossenen ist der Antrag nicht mehr
          // entscheidbar (Altbestand; das Schließen verlangt heute die Entscheidung).
          status: { notIn: ['VERWORFEN', 'GESCHLOSSEN'] },
        },
        select: {
          id: true,
          programmId: true,
          nummer: true,
          titel: true,
          verwerfenBegruendung: true,
          verwerfenBeantragtVon: true,
          vertraulich: true,
          auswirkung: true,
        },
        orderBy: [{ nummer: 'asc' }, { id: 'asc' }],
      })
    : [];
  const ereignisse = await verwerfbareEreignisse(ctx, programmIds);
  // Offene Entfallen-Anträge (Freigabe durch eine zweite Person mit
  // Würdigungsrecht); nur offene Durchführungen – eingereichte sind erst nach
  // der Zurückweisung entscheidbar.
  const mitWuerdigung = vorgemerkt.filter((v) => kannWuerdigen(v.nutzer, v.mandant.id));
  const entfallen = mitWuerdigung.length
    ? await ctx.tx.durchfuehrung.findMany({
        where: {
          kontrolle: { programmId: { in: mitWuerdigung.map((v) => v.programmId) } },
          status: { in: ['GEPLANT', 'IN_DURCHFUEHRUNG', 'ZURUECKGEWIESEN'] },
          entfallenBegruendung: { not: null },
        },
        select: {
          id: true,
          periodeLabel: true,
          anlass: true,
          entfallenBegruendung: true,
          entfallenVon: true,
          kontrolle: { select: { code: true, programmId: true } },
        },
        orderBy: [{ periodeVon: 'asc' }, { id: 'asc' }],
      })
    : [];
  const staendeJe = gruppiere(abweichungsStaende, (s) => s.kontrolleId);
  const verwerfenJe = gruppiere(verwerfen, (f) => f.programmId);
  const ereignisseJe = gruppiere(ereignisse, (e) => e.programmId);
  const entfallenJe = gruppiere(entfallen, (d) => d.kontrolle.programmId);

  // Titel und Begründung vertraulicher Feststellungen in Verwerfen-Anträgen nur
  // für die Kanzleileitung (tcms-s12); für alle anderen ohne beides wie bisher
  // (Fachkonzept §13 – der Eintrag hat keine maskierte Variante).
  const vertraulichLesbar = liestAlleVertraulichen(ctx.akteur);
  for (const { mandant, nutzer, programmId, risiken, abweichungen } of vorgemerkt) {
    for (const r of risiken) {
      for (const u of r.uebersteuerungen) {
        if (u.status !== 'BEANTRAGT' || !zweitePerson(nutzer, u.beantragtVon)) continue;
        korb.vierAugen.push({
          mandant,
          art: 'UEBERSTEUERUNG',
          key: u.id,
          objektId: r.id,
          titel: `${r.code} · ${r.titel}`,
          detail: `Netto (${u.sicht === 'DESIGN' ? 'Design' : 'Betrieb'}) ${KLASSE_LABEL[u.berechnet]} → ${KLASSE_LABEL[u.klasse]}`,
          begruendung: u.begruendung,
          beantragtVon: [u.beantragtVon],
          beantragtAm: u.beantragtAm,
        });
      }
    }
    for (const x of abweichungen) {
      // Dieselbe Regel wie die Operation: Stände bis zum offenen Stand, nach Version.
      const info = antragDerAbweichung(staendeJe.get(x.id) ?? [], x);
      if (!x.abweichung || !zweitePerson(nutzer, info.von)) continue;
      korb.vierAugen.push({
        mandant,
        art: 'FREQUENZ',
        key: x.standId,
        objektId: x.id,
        titel: `${x.code} · ${x.titel}`,
        detail: `Matrix ${frequenzLabel(x.ableitung.effektiv)} → beantragt ${frequenzLabel(x.abweichung.frequenz)}`,
        begruendung: x.abweichung.begruendung,
        beantragtVon: info.von ? [info.von] : [],
        beantragtAm: info.am,
      });
    }
    for (const f of verwerfenJe.get(programmId) ?? []) {
      // Nur für Personen, die bestätigen dürfen (dieselbe Regel wie die Operation).
      // Offene Maßnahmen verhindern das Bestätigen, nicht das Ablehnen: Der Antrag bleibt stehen.
      const recht = kannVerwerfenBestaetigen(
        nutzer,
        mandant.id,
        f.verwerfenBeantragtVon,
        f.auswirkung,
      );
      if (!recht.erlaubt) continue;
      const ohneInhalt = f.vertraulich && !vertraulichLesbar;
      korb.vierAugen.push({
        mandant,
        art: 'VERWERFEN',
        key: f.id,
        objektId: f.id,
        // Vertrauliche Feststellungen ohne Titel und Begründung (Fachkonzept §13),
        // außer für die Kanzleileitung (tcms-s12).
        titel: `${f.nummer} · ${ohneInhalt ? 'vertrauliche Feststellung' : f.titel}`,
        detail: 'Feststellung verwerfen',
        begruendung: ohneInhalt ? null : f.verwerfenBegruendung,
        beantragtVon: f.verwerfenBeantragtVon ? [f.verwerfenBeantragtVon] : [],
        beantragtAm: null,
      });
    }
    for (const e of ereignisseJe.get(programmId) ?? []) {
      // Nur, was die Person jetzt bestätigen könnte: dieselbe Regel wie die Operation.
      if (hindernisEreignis('verwerfenBestaetigen', nutzer, mandant.id, e)) continue;
      korb.vierAugen.push({
        mandant,
        art: 'EREIGNIS_VERWERFEN',
        key: e.id,
        objektId: e.id,
        // Ereignisse haben keine vertrauliche Variante: Titel und Begründung sieht jede
        // Person mit Zugang zum Mandanten. Ein Ereignis mit angelegter Feststellung
        // lässt sich nicht verwerfen und steht deshalb nie hier.
        titel: `${e.nummer} · ${e.titel}`,
        detail: 'Ereignis verwerfen',
        begruendung: e.verwerfenBegruendung,
        beantragtVon: e.verwerfenBeantragtVon ? [e.verwerfenBeantragtVon] : [],
        beantragtAm: null,
      });
    }
    for (const d of entfallenJe.get(programmId) ?? []) {
      if (!zweitePerson(nutzer, d.entfallenVon)) continue;
      korb.vierAugen.push({
        mandant,
        art: 'ENTFALLEN',
        key: d.id,
        objektId: d.id,
        titel: `${d.kontrolle.code} · ${periodeFuerKanzlei(d)}`,
        detail: 'Entfallen der Durchführung',
        begruendung: d.entfallenBegruendung,
        beantragtVon: d.entfallenVon ? [d.entfallenVon] : [],
        beantragtAm: null,
      });
    }
    const zurFreigabe = risiken.filter(
      (r) => r.freigabe === 'ZUR_FREIGABE' && zweitePerson(nutzer, r.freigabeEingereichtVon),
    );
    if (zurFreigabe.length > 0) {
      korb.vierAugen.push({
        mandant,
        art: 'RISIKOFREIGABE',
        key: `rf-${mandant.id}`,
        objektId: null,
        titel: `${zurFreigabe.length} ${zurFreigabe.length === 1 ? 'Risiko' : 'Risiken'} zur Freigabe des Inventars`,
        detail:
          zurFreigabe
            .map((r) => r.code)
            .slice(0, 6)
            .join(', ') + (zurFreigabe.length > 6 ? ' …' : ''),
        begruendung: null,
        beantragtVon: [
          ...new Set(
            zurFreigabe.map((r) => r.freigabeEingereichtVon).filter((x): x is string => !!x),
          ),
        ],
        beantragtAm: null,
      });
    }
  }
}
