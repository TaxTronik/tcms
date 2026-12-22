// =============================================================================
// Ereigniseingang (S11): Lader für Liste und Detail zu einem Stichtag sowie
// die Auflösung einer Anlage für den Download (bisher
// apps/web/src/server/ereignisse-daten.ts).
//
// Anlagen (ADR 0001 §6, TS-09): Das Tax-CMS kennt nur den Verweis
// `{ dokumentId, dateiname, mime, groesse, sha256 }` aus dem Audit-Eintrag der
// Meldung. Detail und Liste geben die `dokumentId` nicht heraus; nur
// `ladeEreignisAnlage` löst sie nach Rechteprüfung für den Download auf, und
// der Aufrufer prüft den SHA-256 des Inhalts gegen den Verweis. Umgekehrt
// beantwortet `ladeEreignisAnlagenJeDokument` für eine Dokument-ID der
// kanzleikonsole, welche Ereignisse dieses Mandanten sie referenzieren
// (Abgleich „ungeklärter Anlagen“, tcms-s11).
// =============================================================================

import {
  DienstFehler,
  EreignisAnlageLesenSchema,
  EreignisAnlagenJeDokumentEingabeSchema,
  EreignisLesenSchema,
  EreignisseLesenSchema,
  type Anlage,
  type AnlageVerweis,
  type EreignisAnlageLesen,
  type EreignisAnlagenJeDokument,
  type EreignisAnlagenJeDokumentEingabe,
  type EreignisDetail,
  type EreignisLesen,
  type EreignisListe,
  type EreignisListenEintrag,
  type EreignisseLesen,
  type FolgeDetail,
  type VerlaufEintrag,
} from '@tcms/contract';
import { FOLGE_LABEL, statusAm, type FolgeArt } from '@tcms/domain';
import {
  ereignisZumStand,
  folgeZumStand,
  ladeFruehereEintraege,
  ladeSpaetereEintraege,
  zuweisungZumStand,
  type FruehererEintrag,
  type SpaeterEintrag,
} from '../../kern/rueckrechnung';
import { auditGrenze, heuteDatum, leseStand, tagesende } from '../../kern/zeit';
import type { DienstKontext } from '../../kontext';
import { liestAlleVertraulichen } from '../../rechte';
import {
  ereignisRecht,
  folgenMitWirkung,
  istRisikoFolge,
  type EreignisSchritt,
} from './ereignisse';
import {
  isoTag,
  isoTagOderNull,
  isoZeit,
  isoZeitOderNull,
  namenListe,
  programmVon,
  pruefe,
  pruefeKanzleiZugriff,
  pruefeMandant,
  text,
} from './gemeinsam';

const AKTION_GEMELDET = 'tcms.ereignis.gemeldet';
const AKTION_ERFASST = 'tcms.ereignis.erfasst';
/** Audit-Aktionen, deren Detail die Anlagen einer Meldung trägt (einzige Quelle der Anlagen). */
const ANLAGE_AKTIONEN = [AKTION_GEMELDET, AKTION_ERFASST];
/** Entstehung eines Ereignisses im Audit (Meldung, Erfassung, Profiländerung). */
const MELDUNG_AKTIONEN = [...ANLAGE_AKTIONEN, 'tcms.ereignis.angelegt'];

function stichtag(ctx: DienstKontext, stand: string | undefined) {
  const heute = heuteDatum(ctx.uhr);
  const s = leseStand(stand, heute);
  return { ...s, heute, ende: tagesende(s.stand) };
}

type EreignisRoh = {
  id: string;
  nummer: string;
  typ: string;
  titel: string;
  beschreibung: string;
  quelle: EreignisListenEintrag['quelle'];
  gemeldetVon: string | null;
  gemeldetAm: Date;
  ereignisDatum: Date;
  status: EreignisListenEintrag['status'];
  verwerfenBegruendung: string | null;
  triagiertVon: string | null;
  triagiertAm: Date | null;
};

/** Grunddaten zum Stichtag aus den Audit-Einträgen des Ereignisses danach und davor. */
function grunddaten(
  e: EreignisRoh,
  ende: Date,
  spaeter: readonly SpaeterEintrag[],
  frueher: readonly FruehererEintrag[],
): Omit<EreignisListenEintrag, 'folgen'> {
  // Stand zum Stichtag wie im Tax-CMS-Kontext (kern/rueckrechnung.ts).
  const amStand = ereignisZumStand(e, spaeter, ende, frueher);
  return {
    id: e.id,
    nummer: e.nummer,
    typ: e.typ,
    titel: e.titel,
    beschreibung: e.beschreibung,
    quelle: e.quelle,
    gemeldetVon: e.gemeldetVon,
    gemeldetAm: isoZeit(e.gemeldetAm),
    ereignisDatum: isoTag(e.ereignisDatum),
    status: amStand.status,
    verwerfenBeantragt: !!amStand.verwerfenBegruendung && amStand.status !== 'VERWORFEN',
    triagiertVon: amStand.triagiertVon,
    triagiertAm: isoZeitOderNull(amStand.triagiertAm),
  };
}

// ---------------------------------------------------------------------------
// Liste
// ---------------------------------------------------------------------------

export async function ladeEreignisse(
  ctx: DienstKontext,
  eingabe: EreignisseLesen,
): Promise<EreignisListe> {
  const x = pruefe(EreignisseLesenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  await pruefeMandant(ctx.tx, mandantId);
  const { stand, historisch, heute, ende } = stichtag(ctx, x.stand);
  const kopf = { stand: isoTag(stand), historisch };
  const programm = await programmVon(ctx.tx, mandantId);
  if (!programm) return { ...kopf, programmId: null, ereignisse: [], namen: [] };
  const auditZeit = { historisch, auditEnde: auditGrenze(stand, heute) };
  const spaeter = await ladeSpaetereEintraege(ctx.tx, [programm.id], auditZeit);
  const frueher = await ladeFruehereEintraege(ctx.tx, [programm.id], auditZeit, spaeter);
  const nachStand = (id: string) => spaeter.get(id) ?? [];
  const bisStand = (id: string) => frueher.get(id) ?? [];
  const roh = await ctx.tx.ereignis.findMany({
    where: { programmId: programm.id },
    include: { folgen: { orderBy: { id: 'asc' } } },
    orderBy: [{ gemeldetAm: 'desc' }, { id: 'desc' }],
  });
  const ereignisse = roh
    .filter((e) => e.gemeldetAm.getTime() <= ende.getTime())
    .map((e) => ({
      ...grunddaten(e, ende, nachStand(e.id), bisStand(e.id)),
      folgen: e.folgen.flatMap((f) => {
        const amStand = folgeZumStand(f, nachStand(f.id), ende, {
          ereignis: nachStand(e.id),
          frueher: bisStand(f.id),
        });
        return amStand ? [{ id: f.id, art: f.art, ziel: f.ziel, ...amStand }] : [];
      }),
    }));
  return {
    ...kopf,
    programmId: programm.id,
    ereignisse,
    namen: await namenListe(
      ctx,
      ereignisse.flatMap((e) => [e.gemeldetVon, e.triagiertVon]),
    ),
  };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

/**
 * Aktionen, die der Verlauf eines Ereignisses zeigt (auch die anderer
 * Bereiche: Profiländerung legt Ereignisse an, die Neubewertung erledigt
 * Folgen und schließt Ereignisse ab). Andere Einträge erscheinen nicht – nie
 * ein technischer Aktionsname als Text.
 */
export const EREIGNIS_VERLAUF_AKTIONEN = [
  'tcms.ereignis.gemeldet',
  'tcms.ereignis.erfasst',
  'tcms.ereignis.angelegt',
  'tcms.ereignis.in_triage',
  'tcms.ereignis.folge_angelegt',
  'tcms.ereignis.folge_hinzugefuegt',
  'tcms.ereignis.folge_erledigt',
  'tcms.ereignis.folge_verworfen',
  'tcms.ereignis.verwerfen_beantragt',
  'tcms.ereignis.verwerfen_bestaetigt',
  'tcms.ereignis.verwerfen_abgelehnt',
  'tcms.ereignis.abgeschlossen',
  'tcms.ereignis.erledigt',
] as const;
const VERLAUF = new Set<string>(EREIGNIS_VERLAUF_AKTIONEN);

/** Bezeichnung einer Folge aus dem Detail (`label`, sonst aus der Art). */
function folgeLabel(d: Record<string, unknown>): string {
  if (typeof d['label'] === 'string' && d['label']) return d['label'];
  const art = (d['folge'] ?? d['art']) as FolgeArt | undefined;
  return art && FOLGE_LABEL[art] ? FOLGE_LABEL[art] : 'Folge';
}

/** Lesbarer Verlaufstext zu einem Audit-Eintrag eines Ereignisses oder seiner Folgen. */
export function verlaufText(aktion: string, d: Record<string, unknown>): string | null {
  switch (aktion) {
    case 'tcms.ereignis.gemeldet':
      return d['quelle'] === 'PORTAL' || !d['quelle']
        ? 'Ereignis gemeldet'
        : `Ereignis erfasst (${text(d['quelle']).toLowerCase()})`;
    case 'tcms.ereignis.erfasst':
      return 'Ereignis manuell erfasst';
    case 'tcms.ereignis.angelegt':
      return d['quelle'] === 'Profiländerung'
        ? 'Ereignis aus der Änderung des Geschäftsprofils angelegt'
        : 'Ereignis angelegt';
    case 'tcms.ereignis.in_triage':
      return 'in Prüfung genommen';
    case 'tcms.ereignis.folge_angelegt':
      return `Folge angelegt: ${folgeLabel(d)}${d['ziel'] ? ` ${text(d['ziel'])}` : ''}`;
    case 'tcms.ereignis.folge_hinzugefuegt':
      return `Folge vorgeschlagen: ${folgeLabel(d)}`;
    case 'tcms.ereignis.folge_erledigt':
      return `Folge erledigt: ${folgeLabel(d)}${d['ziel'] ? ` ${text(d['ziel'])}` : ''}${
        d['durch'] === 'Neubewertung' || d['neubewertet'] === true
          ? ' (durch Neubewertung)'
          : d['neubewertet'] === false
            ? ' (ohne Neubewertung)'
            : ''
      }`;
    case 'tcms.ereignis.folge_verworfen':
      return `Folge verworfen: ${folgeLabel(d)}`;
    case 'tcms.ereignis.verwerfen_beantragt':
      return 'Verwerfen des Ereignisses beantragt';
    case 'tcms.ereignis.verwerfen_bestaetigt':
      return 'Ereignis verworfen (zweite Person)';
    case 'tcms.ereignis.verwerfen_abgelehnt':
      return 'Antrag auf Verwerfen abgelehnt';
    case 'tcms.ereignis.abgeschlossen':
      return 'Ereignis abgeschlossen – alle Folgen erledigt oder verworfen';
    case 'tcms.ereignis.erledigt':
      return 'Ereignis erledigt – alle Folgen erledigt oder verworfen (nach Neubewertung)';
    default:
      return null;
  }
}

const ORDNUNG: Record<FolgeDetail['status'], number> = {
  VORGESCHLAGEN: 0,
  ANGELEGT: 1,
  ERLEDIGT: 2,
  VERWORFEN: 3,
};

/** Anlagen aus dem Detail des Meldungs-Audits (nur bekannte Felder, streng). */
function anlagenAus(detail: Record<string, unknown>): AnlageVerweis[] {
  const liste = detail['anlagen'];
  if (!Array.isArray(liste)) return [];
  return liste.flatMap((roh): AnlageVerweis[] => {
    if (typeof roh !== 'object' || roh === null) return [];
    const x = roh as Record<string, unknown>;
    const v = {
      dokumentId: text(x['dokumentId']),
      dateiname: text(x['dateiname']),
      mime: text(x['mime']),
      groesse: typeof x['groesse'] === 'number' ? x['groesse'] : 0,
      sha256: text(x['sha256']),
    };
    return /^[0-9a-f]{64}$/.test(v.sha256) && v.dokumentId ? [v] : [];
  });
}

/**
 * Detail eines Ereignisses zum Stichtag: Folgen mit verknüpften Objekten,
 * Anlagen (ohne Dokument-ID), Meldungs-Audit, Verwerfen-Antrag, Verlauf.
 */
export async function ladeEreignis(
  ctx: DienstKontext,
  eingabe: EreignisLesen,
): Promise<EreignisDetail> {
  const x = pruefe(EreignisLesenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  const { stand, historisch, heute, ende } = stichtag(ctx, x.stand);
  const tx = ctx.tx;
  const e = await tx.ereignis.findFirst({
    where: { id: x.ereignisId, programm: { mandantId } },
    include: { folgen: { orderBy: { id: 'asc' } } },
  });
  if (!e || e.gemeldetAm.getTime() > ende.getTime()) throw new DienstFehler('NICHT_GEFUNDEN');

  const folgenIds = e.folgen.map((f) => f.id);
  const audits = await tx.auditEvent.findMany({
    where: {
      OR: [
        { objektTyp: 'Ereignis', objektId: e.id },
        { objektTyp: 'EreignisFolge', objektId: { in: folgenIds } },
      ],
      programmId: e.programmId,
    },
    orderBy: { pos: 'asc' },
    select: {
      pos: true,
      at: true,
      actorId: true,
      aktion: true,
      objektTyp: true,
      objektId: true,
      detail: true,
      hash: true,
    },
  });
  const det = (a: (typeof audits)[number]) => (a.detail ?? {}) as Record<string, unknown>;

  const dIds = e.folgen
    .filter((f) => f.art === 'KONTROLLE_AUSSERPLANMAESSIG' && f.objektId)
    .map((f) => f.objektId!);
  const fIds = e.folgen
    .filter((f) => f.art === 'FESTSTELLUNG_ANLEGEN' && f.objektId)
    .map((f) => f.objektId!);
  const durchf = dIds.length
    ? await tx.durchfuehrung.findMany({
        where: { id: { in: dIds }, kontrolle: { programmId: e.programmId } },
        include: { kontrolle: { select: { code: true } } },
        orderBy: { id: 'asc' },
      })
    : [];
  const festst = fIds.length
    ? await tx.feststellung.findMany({
        where: { id: { in: fIds }, programmId: e.programmId },
        select: { id: true, nummer: true },
        orderBy: { id: 'asc' },
      })
    : [];
  const dJe = new Map(durchf.map((d) => [d.id, d]));
  const fJe = new Map(festst.map((f) => [f.id, f]));

  // Audit-Zeitstempel sind echte Zeit (auditGrenze, kern/zeit.ts).
  const auditEnde = auditGrenze(stand, heute);
  const bisEnde = (a: { at: Date }) => a.at.getTime() <= auditEnde.getTime();
  const eintraege = (id: string, danach: boolean): FruehererEintrag[] =>
    audits
      .filter((a) => a.objektId === id && bisEnde(a) !== danach)
      .map((a) => ({
        aktion: a.aktion,
        objektId: a.objektId,
        detail: det(a),
        actorId: a.actorId,
        at: a.at,
      }));
  const nachStand = (id: string) => eintraege(id, true);
  const bisStand = (id: string) => eintraege(id, false);
  const folgenAmStand = e.folgen.flatMap((f) => {
    // Stand zum Stichtag wie Liste und Kontext (kern/rueckrechnung.ts); später
    // hinzugefügte Folgen gehören nicht zum Stand.
    const amStand = folgeZumStand(f, nachStand(f.id), ende, {
      ereignis: nachStand(e.id),
      frueher: bisStand(f.id),
    });
    return amStand ? [{ f, art: f.art, ...amStand }] : [];
  });
  const folgen: FolgeDetail[] = (await folgenMitWirkung(tx, folgenAmStand))
    .map(({ f, status, objektId, wirkung }): FolgeDetail => {
      const verwRoh = audits
        .filter((a) => a.objektId === f.id && a.aktion === 'tcms.ereignis.folge_verworfen')
        .at(-1);
      const angelegtRoh = audits
        .filter((a) => a.objektId === f.id && a.aktion === 'tcms.ereignis.folge_angelegt')
        .at(-1);
      const verw = verwRoh && bisEnde(verwRoh) ? verwRoh : undefined;
      const angelegt = angelegtRoh && bisEnde(angelegtRoh) ? angelegtRoh : undefined;
      const d = objektId ? dJe.get(objektId) : undefined;
      const { zustaendig, frist } = zuweisungZumStand(status, f);
      return {
        id: f.id,
        art: f.art,
        ziel: f.ziel,
        text: f.text,
        zustaendig,
        frist: isoTagOderNull(frist),
        status,
        erledigtAm: status === 'ERLEDIGT' ? isoZeitOderNull(f.erledigtAm) : null,
        objektId,
        neubewertet: status === 'ERLEDIGT' && istRisikoFolge(f) ? wirkung : null,
        durchfuehrung: d
          ? {
              id: d.id,
              code: d.kontrolle.code,
              periodeLabel: d.periodeLabel,
              faelligAm: isoTag(d.faelligAm),
              anzeige: statusAm(
                {
                  status: d.status,
                  periodeBis: d.periodeBis,
                  faelligAm: d.faelligAm,
                  begonnenAm: d.begonnenAm,
                  eingereichtAm: d.eingereichtAm,
                  zurueckgewiesenAm: d.zurueckgewiesenAm,
                  abgeschlossenAm: d.abgeschlossenAm,
                  entfallenAm: d.entfallenAm,
                },
                stand,
              ),
            }
          : null,
        feststellung: objektId ? (fJe.get(objektId) ?? null) : null,
        verwerfen: verw
          ? {
              begruendung: text(det(verw)['begruendung']),
              vonId: verw.actorId,
              am: isoZeit(verw.at),
            }
          : null,
        angelegt: angelegt ? { vonId: angelegt.actorId, am: isoZeit(angelegt.at) } : null,
      };
    })
    .sort((a, b) => ORDNUNG[a.status] - ORDNUNG[b.status]);

  const meldungRoh = audits.find(
    (a) => a.objektTyp === 'Ereignis' && MELDUNG_AKTIONEN.includes(a.aktion),
  );
  const anlagen: Anlage[] =
    meldungRoh && ANLAGE_AKTIONEN.includes(meldungRoh.aktion)
      ? anlagenAus(det(meldungRoh)).map(({ dokumentId: _d, ...a }) => a)
      : [];
  const antrag = audits
    .filter((a) => a.objektTyp === 'Ereignis' && a.aktion === 'tcms.ereignis.verwerfen_beantragt')
    .at(-1);
  const bestaetigt = audits
    .filter((a) => a.objektTyp === 'Ereignis' && a.aktion === 'tcms.ereignis.verwerfen_bestaetigt')
    .at(-1);
  const verlauf: VerlaufEintrag[] = audits
    .filter((a) => bisEnde(a) && VERLAUF.has(a.aktion))
    .map((a) => ({
      pos: a.pos,
      at: isoZeit(a.at),
      actorId: a.actorId,
      text: verlaufText(a.aktion, det(a)) ?? '',
    }))
    .reverse();
  const basis = grunddaten(e, ende, nachStand(e.id), bisStand(e.id));
  // Verwerfen-Antrag zum Stichtag (kern/rueckrechnung.ts): ein später abgelehnter oder
  // durch den Abschluss geleerter Antrag steht nur noch im Audit, mit Person und Zeitpunkt seines Eintrags.
  const amStand = ereignisZumStand(e, nachStand(e.id), ende, bisStand(e.id));
  const antragHeute =
    amStand.verwerfenBegruendung === e.verwerfenBegruendung &&
    !nachStand(e.id).some((a) => a.aktion === 'tcms.ereignis.verwerfen_beantragt');
  const antragBisStand = audits
    .filter(
      (a) =>
        a.objektTyp === 'Ereignis' &&
        a.aktion === 'tcms.ereignis.verwerfen_beantragt' &&
        bisEnde(a),
    )
    .at(-1);
  const verwerfenAntrag =
    amStand.verwerfenBegruendung && amStand.status !== 'VERWORFEN'
      ? {
          vonId: antragHeute ? e.verwerfenBeantragtVon : (antragBisStand?.actorId ?? null),
          am: isoZeit((antragHeute ? antrag : antragBisStand)?.at ?? e.gemeldetAm),
          begruendung: amStand.verwerfenBegruendung,
          // Bestätigen ist nur im aktuellen Stand möglich; ein historischer Antrag hat
          // hier keine Kennung.
          antragId: antragHeute ? (e.verwerfenAntragId ?? '') : '',
        }
      : null;
  const verwerfen =
    amStand.status === 'VERWORFEN' && amStand.verwerfenBegruendung
      ? {
          vonId: bestaetigt?.actorId ?? null,
          am: isoZeit(bestaetigt?.at ?? e.gemeldetAm),
          begruendung: amStand.verwerfenBegruendung,
        }
      : null;
  // Rechte-Kennzeichen auf dem aktuellen Stand der Zeile, mit derselben
  // Vorbedingung wie die Operationen (`hindernisEreignis`); im historischen
  // Stand schreibgeschützt (Regel 6: weder erlaubt noch ein 403-Grund).
  const aktuell = historisch ? null : { ...e, folgen: await folgenMitWirkung(tx, e.folgen) };
  const recht = (schritt: EreignisSchritt) =>
    aktuell
      ? ereignisRecht(schritt, ctx.akteur, mandantId, aktuell)
      : { erlaubt: false, verweigerung: null };
  return {
    ...basis,
    stand: isoTag(stand),
    historisch,
    rechte: {
      abschliessen: recht('abschliessen'),
      verwerfen: {
        beantragen: recht('verwerfenBeantragen'),
        bestaetigen: recht('verwerfenBestaetigen'),
      },
    },
    folgen,
    anlagen,
    // Ketten-Hash nur für die Kanzleileitung, die das Audit liest (ADR 0001
    // §5.1/§10.2): Mit zwei eigenen Meldungen als Anker ließe ein ungeschlüsselter
    // Hash fremde – auch maskierte – Einträge dazwischen offline bestätigen.
    meldung: meldungRoh
      ? {
          aktion: meldungRoh.aktion,
          at: isoZeit(meldungRoh.at),
          hash: liestAlleVertraulichen(ctx.akteur) ? meldungRoh.hash : null,
        }
      : null,
    verwerfenAntrag,
    verwerfen,
    verlauf,
    namen: await namenListe(ctx, [
      basis.gemeldetVon,
      basis.triagiertVon,
      verwerfenAntrag?.vonId,
      verwerfen?.vonId,
      ...folgen.flatMap((f) => [f.zustaendig, f.verwerfen?.vonId, f.angelegt?.vonId]),
      ...verlauf.map((v) => v.actorId),
    ]),
  };
}

// ---------------------------------------------------------------------------
// Anlage für den Download auflösen (TS-09)
// ---------------------------------------------------------------------------

/**
 * Liefert den Verweis einer Anlage zur Meldung eines Ereignisses dieses
 * Mandanten – nur aus dem Meldungs-Audit (keine frei wählbaren Dokument-IDs).
 * Der Aufrufer (kanzleikonsole bzw. Demo) liefert die Datei aus und prüft
 * dabei den SHA-256 des Inhalts gegen `sha256`.
 */
export async function ladeEreignisAnlage(
  ctx: DienstKontext,
  eingabe: EreignisAnlageLesen,
): Promise<AnlageVerweis> {
  const x = pruefe(EreignisAnlageLesenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  const e = await ctx.tx.ereignis.findFirst({
    where: { id: x.ereignisId, programm: { mandantId } },
    select: { id: true, programmId: true },
  });
  if (!e) throw new DienstFehler('NICHT_GEFUNDEN');
  const meldung = await ctx.tx.auditEvent.findFirst({
    where: {
      objektTyp: 'Ereignis',
      objektId: e.id,
      programmId: e.programmId,
      aktion: { in: ANLAGE_AKTIONEN },
    },
    orderBy: { pos: 'asc' },
    select: { detail: true },
  });
  const anlage = meldung
    ? anlagenAus((meldung.detail ?? {}) as Record<string, unknown>).find(
        (a) => a.sha256 === x.sha256,
      )
    : undefined;
  if (!anlage) throw new DienstFehler('NICHT_GEFUNDEN');
  return anlage;
}

// ---------------------------------------------------------------------------
// Ereignis-Anlagen je Dokument (Abgleich der kanzleikonsole, tcms-s11)
// ---------------------------------------------------------------------------

/**
 * Ereignisse dieses Mandanten, deren Meldung die Dokument-ID als Anlage nennt
 * (Gegenstück zu `ladeNachweiseJeDokument`, ADR 0001 §6). Die kanzleikonsole
 * gibt eine „ungeklärte Anlage“ (Portal-Meldung mit unklarem Ausgang) nur
 * frei, wenn die Liste leer ist.
 *
 * - Nur Kanzleipersonen mit Leserecht (`pruefeKanzleiZugriff`); Kontakte,
 *   fremde und unbekannte Mandanten → NICHT_GEFUNDEN.
 * - Die Zugehörigkeit prüft die Abfrage selbst (Meldungs-Audit → Ereignis
 *   desselben Programms → Programm des Mandanten; RLS trennt nur Tenants):
 *   Eine Dokument-ID eines anderen Mandanten ergibt dieselbe leere Liste wie
 *   eine unbekannte (kein Orakel).
 * - Vergleich ohne Groß-/Kleinschreibung: Die Meldung speichert die ID so, wie
 *   die kanzleikonsole sie schickte; eine anders geschriebene UUID ist dasselbe
 *   Dokument. Ein falsches „nicht referenziert“ gäbe ein gebundenes Dokument
 *   frei, ein zu weiter Treffer hält es nur fest (fail closed).
 * - Was eine Anlage ist, entscheidet dieselbe Regel wie Detail und Download
 *   (`anlagenAus`); die SQL-Bedingung grenzt nur vor (Obermenge).
 * - Ausgabe (RT-01): ID, Nummer und Status des Ereignisses, SHA-256 der Anlage,
 *   `entfernt`. Ereignisse sind nicht vertraulich (ADR 0001 §10.2); dieselben
 *   Angaben sieht jede Kanzleiperson mit Leserecht in Liste und Detail, die
 *   Dokument-ID jeder Anlage über `ladeEreignisAnlage`. Feststellungen aus dem
 *   Ereignis gehen nicht ein – auch keine Nummer.
 */
export async function ladeEreignisAnlagenJeDokument(
  ctx: DienstKontext,
  eingabe: EreignisAnlagenJeDokumentEingabe,
): Promise<EreignisAnlagenJeDokument> {
  const x = pruefe(EreignisAnlagenJeDokumentEingabeSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  // Kanonisch klein (Vertrag); der Vergleich unten verlangt das.
  const dokumentId = x.dokumentId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  await pruefeMandant(ctx.tx, mandantId);
  const zeilen = await ctx.tx.$queryRaw<
    {
      ereignisId: string;
      nummer: string;
      status: EreignisListenEintrag['status'];
      detail: unknown;
    }[]
  >`
    SELECT e.id AS "ereignisId", e.nummer, e.status::text AS status, a.detail
    FROM "AuditEvent" a
    JOIN "Ereignis" e
      ON e.tenant_id = a.tenant_id AND e.id = a."objektId" AND e."programmId" = a."programmId"
    JOIN "TcmsProgramm" p ON p.tenant_id = e.tenant_id AND p.id = e."programmId"
    WHERE p."mandantId" = ${mandantId}::uuid
      AND a."objektTyp" = 'Ereignis'
      AND a.aktion IN (${AKTION_GEMELDET}, ${AKTION_ERFASST})
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(a.detail -> 'anlagen') = 'array'
            THEN a.detail -> 'anlagen' ELSE '[]'::jsonb END
        ) AS el(anlage)
        WHERE lower(el.anlage ->> 'dokumentId') = ${dokumentId}
      )
    ORDER BY e.nummer, e.id, a.pos`;
  const gesehen = new Set<string>();
  const anlagen: EreignisAnlagenJeDokument['anlagen'] = [];
  for (const z of zeilen) {
    const detail = (z.detail ?? {}) as Record<string, unknown>;
    for (const a of anlagenAus(detail)) {
      if (a.dokumentId.toLowerCase() !== dokumentId) continue;
      const schluessel = `${z.ereignisId}|${a.sha256}`;
      if (gesehen.has(schluessel)) continue;
      gesehen.add(schluessel);
      anlagen.push({
        ereignisId: z.ereignisId,
        nummer: z.nummer,
        status: z.status,
        sha256: a.sha256,
        entfernt: false,
      });
    }
  }
  return { dokumentId, anlagen };
}
