// =============================================================================
// Ereigniseingang und Triage (S11): schreibende Operationen. Ein Ereignis ist
// erst erledigt, wenn jede Folge erledigt oder begründet verworfen ist.
//
// Muster wie bei Feststellungen (TS-05): Ereignis-Zeile unter Sperre laden
// (Zugehörigkeit zum Mandanten geprüft), dann Recht, Status und Folgen aus
// der gesperrten Zeile prüfen, ändern und protokollieren. Folgen werden mit
// bedingtem Update übernommen (Status unverändert, sonst KONFLIKT).
//
// Sperrreihenfolge: Programm → Ereignis → Risiken (nach ID) → Kontrollen (nach
// ID) → Folgen und neue Zeilen → Nummernkreise. Wer eine Folge ändert, die ein
// Risiko betrifft, sperrt das Risiko vor der Folge (die Neubewertung ändert
// dieselbe Folge unter der Risikosperre).
//
// Ein offener Antrag auf Verwerfen friert die Folgen ein: Solange er besteht,
// werden keine Folgen angelegt oder vorgeschlagen (erst ablehnen bzw.
// zurückziehen). Die Bestätigung nennt die Kennung des gesehenen Antrags.
// =============================================================================

import { randomUUID } from 'node:crypto';
import {
  DienstFehler,
  EreignisAktionSchema,
  EreignisErfassenSchema,
  EreignisVerwerfenBeantragenSchema,
  EreignisVerwerfenBestaetigenSchema,
  FolgeAktionSchema,
  FolgeHinzufuegenSchema,
  FolgenAnlegenSchema,
  FolgeVerwerfenSchema,
  nichtBerechtigt,
  type Akteur,
  type EreignisAktion,
  type EreignisErfassen,
  type EreignisErfasst,
  type EreignisErgebnis,
  type EreignisVerwerfenBeantragen,
  type EreignisVerwerfenBestaetigen,
  type FolgeAktion,
  type FolgeErgebnis,
  type FolgeHinzufuegen,
  type FolgenAngelegt,
  type FolgenAnlegen,
  type FolgeVerwerfen,
  type VerweigerungGrund,
} from '@tcms/contract';
import type { Tx } from '@tcms/db';
import {
  EREIGNISTYPEN,
  ereignistyp,
  ereignisErledigt,
  kalenderjahr,
  FOLGE_LABEL,
  type FolgeArt,
} from '@tcms/domain';
import type { Protokoll } from '../../audit';
import { naechsteEreignisnummer } from '../../kern/nummern';
import { heuteDatum } from '../../kern/zeit';
import {
  istZuweisungZulaessig,
  ladeZustaendigkeitsPools,
} from '../../kern/zustaendigkeit-pruefung';
import type { DienstKontext } from '../../kontext';
import { gleicheId, kannBearbeiten, zweitePerson } from '../../rechte';
import { sperreKontrollen, sperreRisiken } from '../risiken-kontrollen/gemeinsam';
import {
  alsTag,
  GEAENDERT,
  halteProgramm,
  halteProgrammDes,
  isoTag,
  KEIN_PROGRAMM,
  KEIN_RECHT,
  legeAusserplanmaessigeDurchfuehrungAn,
  legeFeststellungAn,
  programmVon,
  pruefe,
  fristFehler,
  pruefeEreignisDatum,
  pruefeKanzleiZugriff,
  pruefeMandant,
  sperreEreignis,
  ZWEITE_PERSON,
  aendere,
} from './gemeinsam';

const ABGESCHLOSSEN = 'Das Ereignis ist bereits erledigt oder verworfen.';
const KEIN_ANTRAG = 'Es liegt kein offener Antrag auf Verwerfen vor.';
const ANTRAG_OFFEN =
  'Das Verwerfen des Ereignisses ist beantragt. Den Antrag zuerst ablehnen bzw. zurückziehen.';
const FOLGEN_MIT_WIRKUNG =
  'Es sind bereits Folgen angelegt. Diese einzeln erledigen oder verwerfen und das Ereignis dann abschließen.';

// ---------------------------------------------------------------------------
// Anlegen (gemeinsam für Kanzlei, Portal und Länder-Monitor)
// ---------------------------------------------------------------------------

/**
 * Legt ein Ereignis mit den Katalogfolgen als Vorschläge an (Triage folgt in
 * S11). Hält zuerst die Programmzeile (`FOR KEY SHARE`), dann den Nummernkreis
 * des Programms (TS-05: Programm → Nummernkreis). `vorDemAnlegen` läuft nach
 * der Nummernvergabe und vor dem INSERT (Portal: Rollen festhalten und prüfen).
 */
export async function legeEreignisAn(
  tx: Tx,
  a: {
    programmId: string;
    typ: string;
    titel: string;
    beschreibung: string;
    quelle: 'PORTAL' | 'KONTROLLE' | 'STAMMDATEN' | 'RSS' | 'MANUELL';
    gemeldetVon: string;
    ereignisDatum: Date;
    zeitpunkt: Date;
    vorDemAnlegen?: () => Promise<void>;
  },
): Promise<{ id: string; nummer: string; folgen: number }> {
  await halteProgramm(tx, a.programmId);
  const nummer = await naechsteEreignisnummer(tx, a.programmId, kalenderjahr(a.zeitpunkt));
  if (a.vorDemAnlegen) await a.vorDemAnlegen();
  const kat = ereignistyp(a.typ);
  const folgen: { art: FolgeArt; ziel: string | null; text: string }[] = kat
    ? kat.folgen.map((f) => ({ art: f.art, ziel: f.ziel ?? null, text: f.text }))
    : [{ art: 'HINWEIS', ziel: null, text: 'Meldung sichten und Folgen festlegen' }];
  const e = await tx.ereignis.create({
    data: {
      programmId: a.programmId,
      nummer,
      typ: a.typ,
      titel: a.titel,
      beschreibung: a.beschreibung,
      quelle: a.quelle,
      gemeldetVon: a.gemeldetVon,
      gemeldetAm: a.zeitpunkt,
      ereignisDatum: a.ereignisDatum,
      status: 'NEU',
      folgen: { create: folgen },
    },
    select: { id: true },
  });
  return { id: e.id, nummer, folgen: folgen.length };
}

// ---------------------------------------------------------------------------
// Laden und Prüfen unter Sperre
// ---------------------------------------------------------------------------

async function ladeGesperrt(ctx: DienstKontext, mandantId: string, ereignisId: string) {
  await sperreEreignis(ctx.tx, mandantId, ereignisId);
  const e = await ctx.tx.ereignis.findUniqueOrThrow({
    where: { id: ereignisId },
    include: { folgen: { orderBy: { id: 'asc' } } },
  });
  return { ...e, folgen: await folgenMitWirkung(ctx.tx, e.folgen) };
}
type Gesperrt = Awaited<ReturnType<typeof ladeGesperrt>>;

function pruefeOffen(e: { status: string }): void {
  if (e.status === 'ERLEDIGT' || e.status === 'VERWORFEN') {
    throw new DienstFehler('KONFLIKT', ABGESCHLOSSEN);
  }
}

/** Gemeinsame Prüfung: Bearbeitungsrecht und Ereignis offen. */
async function ladeZumAendern(ctx: DienstKontext, mandantId: string, ereignisId: string) {
  const e = await ladeGesperrt(ctx, mandantId, ereignisId);
  if (!kannBearbeiten(ctx.akteur, mandantId)) throw nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
  pruefeOffen(e);
  return e;
}

/** Folgen anlegen oder vorschlagen: nicht bei offenem Antrag auf Verwerfen. */
function pruefeKeinAntrag(e: { verwerfenBegruendung: string | null }): void {
  if (e.verwerfenBegruendung) throw new DienstFehler('KONFLIKT', ANTRAG_OFFEN);
}

/** Folge zur Bewertung eines Risikos: trägt die Markierung „neu bewerten“. */
export function istRisikoFolge(f: { art: FolgeArt }): boolean {
  return f.art === 'RISIKO_NEU_BEWERTEN' || f.art === 'RISIKO_AKTIVIEREN';
}

/**
 * Ergänzt je Folge `wirkung`: mit einem Objekt verknüpft (markiertes bzw.
 * benanntes Risiko, außerplanmäßige Durchführung, Feststellung). Folgen ohne
 * Objekt (Hinweis, Profil ändern, Risiko aktivieren ohne Risiko im Programm)
 * erledigt jede bearbeitende Person ohne Nachweis. Dasselbe gilt für eine
 * erledigte Risikofolge ohne Neubewertung: Nur mit Neubewertung verweist sie
 * auf den neuen Risikostand (`bewerte`, `erledigeFolge`), sonst auf das Risiko.
 */
export async function folgenMitWirkung<
  F extends { art: FolgeArt; status: FolgeStand['status']; objektId: string | null },
>(tx: Tx, folgen: readonly F[]): Promise<(F & { wirkung: boolean })[]> {
  const zuPruefen = folgen.flatMap((f) =>
    f.status === 'ERLEDIGT' && istRisikoFolge(f) && f.objektId ? [f.objektId] : [],
  );
  const staende = new Set(
    zuPruefen.length
      ? (
          await tx.risikoStand.findMany({
            where: { id: { in: zuPruefen } },
            select: { id: true },
            orderBy: { id: 'asc' },
          })
        ).map((s) => s.id)
      : [],
  );
  return folgen.map((f) => ({
    ...f,
    wirkung:
      f.objektId != null &&
      (f.status !== 'ERLEDIGT' || !istRisikoFolge(f) || staende.has(f.objektId)),
  }));
}

/** „In Triage" beim ersten Triage-Schritt (Status NEU), sonst nichts. */
async function triageStart(
  ctx: DienstKontext,
  e: Pick<Gesperrt, 'id' | 'status' | 'nummer' | 'programmId'>,
  zeitpunkt: Date,
): Promise<Protokoll | null> {
  if (e.status !== 'NEU') return null;
  const n = await ctx.tx.ereignis.updateMany({
    where: { id: e.id, status: 'NEU' },
    data: { status: 'IN_TRIAGE', triagiertVon: ctx.akteur.id, triagiertAm: zeitpunkt },
  });
  if (n.count !== 1) throw new DienstFehler('KONFLIKT', GEAENDERT);
  return {
    aktion: 'tcms.ereignis.in_triage',
    objektTyp: 'Ereignis',
    objektId: e.id,
    programmId: e.programmId,
    detail: { nummer: e.nummer },
  };
}

/** Folge, die die Neubewertungs-Markierung eines Risikos tragen kann. */
function risikoDerFolge(folge: { art: FolgeArt; objektId: string | null }): string | null {
  return istRisikoFolge(folge) ? folge.objektId : null;
}

/**
 * Sperrt das Risiko einer Folge, bevor die Folge geändert wird (TS-05:
 * Ereignis → Risiko → Folge; die Neubewertung sperrt das Risiko und ändert
 * danach dieselbe Folge). Liefert, ob ein Risiko des Programms gesperrt ist.
 */
async function sperreRisikoDerFolge(
  ctx: DienstKontext,
  e: Pick<Gesperrt, 'programmId'>,
  folge: { art: FolgeArt; objektId: string | null },
): Promise<boolean> {
  const risikoId = risikoDerFolge(folge);
  if (!risikoId) return false;
  const r = await ctx.tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Risiko" WHERE id = ${risikoId} AND "programmId" = ${e.programmId}
    FOR UPDATE`;
  return r.length === 1;
}

/**
 * Der Risikostand, mit dem eine angelegte Folge erledigt ist, sonst null (unter
 * der Sperre des Risikos). Solange die Folge angelegt ist, nimmt nur eine
 * Neubewertung die Markierung zurück (`gibMarkierungFrei` lässt sie stehen):
 * Ist sie weg und das Risiko aktiv, wurde seit dem Anlegen neu bewertet bzw.
 * das Risiko aufgenommen.
 */
async function neubewertungZurFolge(
  ctx: DienstKontext,
  folge: { objektId: string | null },
  zeitpunkt: Date,
): Promise<string | null> {
  if (!folge.objektId) return null;
  const r = await ctx.tx.risiko.findUnique({
    where: { id: folge.objektId },
    select: {
      neuBewerten: true,
      entscheidung: true,
      inaktivAb: true,
      staende: { where: { gueltigBis: null }, select: { id: true }, orderBy: { id: 'asc' } },
    },
  });
  if (!r || r.neuBewerten || r.entscheidung !== 'UEBERNOMMEN') return null;
  if (r.inaktivAb && r.inaktivAb.getTime() <= zeitpunkt.getTime()) return null;
  return r.staende[0]?.id ?? null;
}

/**
 * Hebt die Neubewertungs-Markierung eines Risikos auf, wenn weder eine andere
 * angelegte Folge noch eine Profiländerung (`neuBewertenProfilStandId`) sie
 * braucht. Die Risiko-Zeile hat der Aufrufer vor der Änderung der Folge
 * gesperrt (`sperreRisikoDerFolge`), damit ein gleichzeitiges Markieren nicht
 * verloren geht (TS-05). Das Aufheben ist keine Neubewertung und heißt im
 * Audit auch nicht so.
 */
async function gibMarkierungFrei(
  ctx: DienstKontext,
  e: Pick<Gesperrt, 'programmId' | 'nummer'>,
  folge: { id: string; art: FolgeArt; objektId: string | null; ziel: string | null },
  anlass: string,
  risikoGesperrt: boolean,
): Promise<Protokoll | null> {
  if (!risikoGesperrt || !folge.objektId) return null;
  const tx = ctx.tx;
  const andere = await tx.ereignisFolge.count({
    where: {
      id: { not: folge.id },
      objektId: folge.objektId,
      art: { in: ['RISIKO_NEU_BEWERTEN', 'RISIKO_AKTIVIEREN'] },
      status: 'ANGELEGT',
    },
  });
  if (andere > 0) return null;
  const n = await tx.risiko.updateMany({
    where: { id: folge.objektId, neuBewerten: true, neuBewertenProfilStandId: null },
    data: { neuBewerten: false },
  });
  if (n.count === 0) return null;
  return {
    aktion: 'tcms.risiko.markierung_aufgehoben',
    objektTyp: 'Risiko',
    objektId: folge.objektId,
    programmId: e.programmId,
    detail: { code: folge.ziel, anlass },
  };
}

function ergebnis(e: { id: string; nummer: string }, status: EreignisErgebnis['status']) {
  return { id: e.id, nummer: e.nummer, status };
}

// ---------------------------------------------------------------------------
// In Prüfung nehmen
// ---------------------------------------------------------------------------

export async function nehmeEreignisInPruefung(
  ctx: DienstKontext,
  eingabe: EreignisAktion,
): Promise<EreignisErgebnis> {
  const x = pruefe(EreignisAktionSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (_tx, zeitpunkt) => {
    const e = await ladeZumAendern(ctx, mandantId, x.ereignisId);
    if (e.status !== 'NEU')
      throw new DienstFehler('KONFLIKT', 'Das Ereignis ist bereits in Prüfung.');
    const p = await triageStart(ctx, e, zeitpunkt);
    return { wert: ergebnis(e, 'IN_TRIAGE'), protokoll: p! };
  });
}

// ---------------------------------------------------------------------------
// Folgen anlegen (Auswahl der Vorschläge)
// ---------------------------------------------------------------------------

interface Plan {
  folge: Gesperrt['folgen'][number];
  zustaendig: string | null;
  frist: Date | null;
  risiko?: { id: string; code: string; aktiv: boolean } | null;
  kontrolle?: { id: string; code: string };
  feststellung?: NonNullable<FolgenAnlegen['folgen'][number]['feststellung']>;
}

/**
 * Übernimmt vorgeschlagene Folgen: markiert Risiken zur Neubewertung, plant
 * außerplanmäßige Durchführungen ein oder legt Feststellungen an (TS-04 über
 * `legeFeststellungAn`). Alle Eingaben werden geprüft, bevor etwas
 * geschrieben wird; eine Folge, die nicht mehr vorgeschlagen ist (auch durch
 * eine gleichzeitige Anfrage), ergibt KONFLIKT. Bei offenem Antrag auf
 * Verwerfen werden keine Folgen angelegt (KONFLIKT).
 *
 * Sperren (TS-05) unabhängig von der Reihenfolge der Eingabe: Programm (KEY
 * SHARE) → Ereignis → betroffene Risiken (nach ID) → Kontrollen (nach ID);
 * erst unter diesen Sperren werden Risiken und Kontrollen geprüft und die
 * Folgen umgesetzt.
 */
export async function legeFolgenAn(
  ctx: DienstKontext,
  eingabe: FolgenAnlegen,
): Promise<FolgenAngelegt> {
  const x = pruefe(FolgenAnlegenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  const heute = heuteDatum(ctx.uhr);
  return aendere(ctx, async (tx, zeitpunkt) => {
    // Programm vor dem Ereignis: Feststellungen aus Folgen halten es ohnehin
    // (Fremdschlüssel), hier in der Reihenfolge der übrigen Operationen.
    await halteProgrammDes(tx, mandantId);
    const e = await ladeZumAendern(ctx, mandantId, x.ereignisId);
    pruefeKeinAntrag(e);
    const t = zeitpunkt.getTime();
    // Betroffene Risiken und Kontrollen vorab nach ID sperren (Codes → IDs sind fest).
    const gewaehlt = x.folgen.flatMap((w) => e.folgen.filter((f) => f.id === w.folgeId));
    const codes = (arten: FolgeArt[]) => [
      ...new Set(
        gewaehlt.filter((f) => arten.includes(f.art) && f.ziel).map((f) => f.ziel as string),
      ),
    ];
    const risikoCodes = codes(['RISIKO_NEU_BEWERTEN', 'RISIKO_AKTIVIEREN']);
    const kontrollCodes = codes(['KONTROLLE_AUSSERPLANMAESSIG']);
    const risikoIds = risikoCodes.length
      ? await tx.risiko.findMany({
          where: { programmId: e.programmId, code: { in: risikoCodes } },
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      : [];
    const kontrollIds = kontrollCodes.length
      ? await tx.kontrolle.findMany({
          where: { programmId: e.programmId, code: { in: kontrollCodes } },
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      : [];
    if (risikoIds.length) {
      await sperreRisiken(
        tx,
        e.programmId,
        risikoIds.map((r) => r.id),
      );
    }
    await sperreKontrollen(
      tx,
      e.programmId,
      kontrollIds.map((k) => k.id),
    );
    const pools = await ladeZustaendigkeitsPools(tx, mandantId, null);
    const plaene: Plan[] = [];
    const fehler: string[] = [];
    const felder: Record<string, string[]> = {};
    const melde = (i: number, text: string) => {
      fehler.push(text);
      (felder[`folgen.${i}`] ??= []).push(text);
    };
    for (const [i, wahl] of x.folgen.entries()) {
      const folge = e.folgen.find((f) => f.id === wahl.folgeId);
      // Folge eines anderen Ereignisses oder Mandanten: wie unbekannt.
      if (!folge) throw new DienstFehler('NICHT_GEFUNDEN');
      if (folge.status !== 'VORGESCHLAGEN') {
        throw new DienstFehler('KONFLIKT', 'Eine gewählte Folge ist nicht mehr offen.');
      }
      const label = `${FOLGE_LABEL[folge.art]}${folge.ziel ? ` ${folge.ziel}` : ''}`;
      if (wahl.zustaendig && !istZuweisungZulaessig(wahl.zustaendig, pools)) {
        melde(i, `${label}: Zuständigkeit ist nicht zulässig.`);
        continue;
      }
      let frist: Date | null = null;
      if (wahl.frist) {
        frist = alsTag(wahl.frist);
        const fehlerFrist = fristFehler(frist, heute, 'Frist liegt in der Vergangenheit.');
        if (fehlerFrist) {
          melde(i, `${label}: ${fehlerFrist}`);
          continue;
        }
      }
      if (wahl.feststellung && folge.art !== 'FESTSTELLUNG_ANLEGEN') {
        melde(i, `${label}: Feststellungsangaben nur bei „Feststellung anlegen".`);
        continue;
      }
      const plan: Plan = {
        folge,
        zustaendig: wahl.zustaendig ? wahl.zustaendig.id.toLowerCase() : null,
        frist,
      };
      if (folge.art === 'RISIKO_NEU_BEWERTEN' || folge.art === 'RISIKO_AKTIVIEREN') {
        const r = folge.ziel
          ? await tx.risiko.findFirst({
              where: { programmId: e.programmId, code: folge.ziel },
              select: { id: true, code: true, entscheidung: true, inaktivAb: true },
            })
          : null;
        const aktiv =
          !!r && r.entscheidung === 'UEBERNOMMEN' && (!r.inaktivAb || r.inaktivAb.getTime() > t);
        if (folge.art === 'RISIKO_NEU_BEWERTEN' && !aktiv) {
          melde(
            i,
            `${label}: Risiko ist im Inventar nicht aktiv – Folge verwerfen oder Risiko zuerst aufnehmen.`,
          );
          continue;
        }
        plan.risiko = r ? { id: r.id, code: r.code, aktiv } : null;
      }
      if (folge.art === 'KONTROLLE_AUSSERPLANMAESSIG') {
        const k = folge.ziel
          ? await tx.kontrolle.findFirst({
              where: { programmId: e.programmId, code: folge.ziel },
              select: { id: true, code: true, aktivAb: true, entfallenAb: true },
            })
          : null;
        if (!k || k.aktivAb.getTime() > t || (k.entfallenAb && k.entfallenAb.getTime() <= t)) {
          melde(i, `${label}: Kontrolle ist im Programm nicht aktiv.`);
          continue;
        }
        if (!frist) {
          melde(i, `${label}: Bitte eine Fälligkeit (Frist) setzen.`);
          continue;
        }
        plan.kontrolle = { id: k.id, code: k.code };
      }
      if (folge.art === 'FESTSTELLUNG_ANLEGEN') {
        if (!wahl.feststellung) {
          melde(i, `${label}: Titel (mind. 5 Zeichen), Klasse, Schwere und Auswirkung angeben.`);
          continue;
        }
        plan.feststellung = wahl.feststellung;
      }
      plaene.push(plan);
    }
    if (fehler.length) {
      throw new DienstFehler('UNGUELTIG', fehler.join(' ').slice(0, 500), felder);
    }

    const protokoll: Protokoll[] = [];
    const start = await triageStart(ctx, e, zeitpunkt);
    if (start) protokoll.push(start);
    const angelegt: FolgenAngelegt['folgen'] = [];
    for (const pl of plaene) {
      const f = pl.folge;
      let objektId: string | null = null;
      let objekt: string | null = null;
      let status: 'ANGELEGT' | 'ERLEDIGT' = 'ANGELEGT';
      let herabgestuft = false;
      if (f.art === 'RISIKO_NEU_BEWERTEN' || (f.art === 'RISIKO_AKTIVIEREN' && pl.risiko?.aktiv)) {
        await tx.risiko.update({ where: { id: pl.risiko!.id }, data: { neuBewerten: true } });
        objektId = pl.risiko!.id;
        protokoll.push({
          aktion: 'tcms.risiko.neu_bewerten_markiert',
          objektTyp: 'Risiko',
          objektId: pl.risiko!.id,
          programmId: e.programmId,
          detail: { code: pl.risiko!.code, anlass: `Ereignis ${e.nummer}` },
        });
      } else if (f.art === 'RISIKO_AKTIVIEREN') {
        objektId = pl.risiko?.id ?? null;
      } else if (f.art === 'KONTROLLE_AUSSERPLANMAESSIG') {
        const d = await legeAusserplanmaessigeDurchfuehrungAn(tx, {
          programmId: e.programmId,
          kontrolleId: pl.kontrolle!.id,
          faelligAm: pl.frist!,
          anlass: `Ereignis ${e.nummer} (${e.typ})`,
          label: `außerplanmäßig (Ereignis ${e.nummer})`,
          ereignisFolgeId: f.id,
          zeitpunkt,
        });
        objektId = d.id;
        objekt = d.code;
        protokoll.push({
          aktion: 'tcms.durchfuehrung.ausserplanmaessig',
          objektTyp: 'Durchfuehrung',
          objektId: d.id,
          programmId: e.programmId,
          detail: {
            kontrolle: d.code,
            anlass: `Ereignis ${e.nummer}`,
            faelligAm: isoTag(pl.frist!),
          },
        });
      } else if (f.art === 'FESTSTELLUNG_ANLEGEN') {
        const fs = pl.feststellung!;
        // TS-04: „keine Auswirkung" nur mit Würdigungsrecht, sonst „unklar".
        const neu = await legeFeststellungAn(ctx, zeitpunkt, {
          mandantId,
          programmId: e.programmId,
          titel: fs.titel,
          sachverhalt: e.beschreibung,
          quelle: 'EREIGNIS',
          quelleText: `Ereignis ${e.nummer} (${e.typ})`,
          ereignisId: e.id,
          klasse: fs.klasse,
          schwere: fs.schwere,
          auswirkung: fs.auswirkung,
          detail: { quelle: `Ereignis ${e.nummer}` },
        });
        objektId = neu.id;
        objekt = neu.nummer;
        status = 'ERLEDIGT';
        herabgestuft = neu.auswirkungHerabgestuft;
        protokoll.push(neu.protokoll);
      }
      const n = await tx.ereignisFolge.updateMany({
        where: { id: f.id, ereignisId: e.id, status: 'VORGESCHLAGEN' },
        data: {
          status,
          objektId,
          zustaendig: pl.zustaendig,
          frist: pl.frist,
          ...(status === 'ERLEDIGT' ? { erledigtAm: zeitpunkt } : {}),
        },
      });
      if (n.count !== 1) throw new DienstFehler('KONFLIKT', GEAENDERT);
      protokoll.push({
        aktion: 'tcms.ereignis.folge_angelegt',
        objektTyp: 'EreignisFolge',
        objektId: f.id,
        programmId: e.programmId,
        detail: {
          ereignis: e.nummer,
          art: f.art,
          label: FOLGE_LABEL[f.art],
          ziel: f.ziel,
          objekt,
          zustaendig: pl.zustaendig,
          frist: pl.frist ? isoTag(pl.frist) : null,
        },
      });
      angelegt.push({
        folgeId: f.id,
        status,
        objektId,
        objekt,
        auswirkungHerabgestuft: herabgestuft,
      });
    }
    return { wert: { ereignisId: e.id, folgen: angelegt }, protokoll };
  });
}

// ---------------------------------------------------------------------------
// Weitere Folge vorschlagen (eigene Triage-Entscheidung)
// ---------------------------------------------------------------------------

export async function fuegeFolgeHinzu(
  ctx: DienstKontext,
  eingabe: FolgeHinzufuegen,
): Promise<FolgeErgebnis> {
  const x = pruefe(FolgeHinzufuegenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  const ziel = x.ziel ?? null;
  if (
    (x.art === 'RISIKO_NEU_BEWERTEN' || x.art === 'RISIKO_AKTIVIEREN') &&
    !/^EC-[A-Z]{3}-\d{2}$/.test(ziel ?? '')
  ) {
    const text = 'Bitte den Risikocode angeben (z. B. EC-UST-02).';
    throw new DienstFehler('UNGUELTIG', text, { ziel: [text] });
  }
  if (x.art === 'KONTROLLE_AUSSERPLANMAESSIG' && !/^K-EC-\d{2}$/.test(ziel ?? '')) {
    const text = 'Bitte den Kontrollcode angeben (z. B. K-EC-02).';
    throw new DienstFehler('UNGUELTIG', text, { ziel: [text] });
  }
  return aendere(ctx, async (tx) => {
    const e = await ladeZumAendern(ctx, mandantId, x.ereignisId);
    pruefeKeinAntrag(e);
    const f = await tx.ereignisFolge.create({
      data: { ereignisId: e.id, art: x.art, ziel, text: x.text },
      select: { id: true },
    });
    return {
      wert: { id: f.id, status: 'VORGESCHLAGEN' as const },
      protokoll: {
        aktion: 'tcms.ereignis.folge_hinzugefuegt',
        objektTyp: 'EreignisFolge',
        objektId: f.id,
        programmId: e.programmId,
        detail: { ereignis: e.nummer, art: x.art, label: FOLGE_LABEL[x.art], ziel, text: x.text },
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Folge erledigen / verwerfen
// ---------------------------------------------------------------------------

async function ladeFolge(
  ctx: DienstKontext,
  mandantId: string,
  ereignisId: string,
  folgeId: string,
) {
  const e = await ladeGesperrt(ctx, mandantId, ereignisId);
  const folge = e.folgen.find((f) => f.id === folgeId);
  // Folge eines anderen Ereignisses (auch eines anderen Mandanten): wie unbekannt.
  if (!folge) throw new DienstFehler('NICHT_GEFUNDEN');
  return { e, folge };
}

/**
 * Erledigt eine angelegte Folge: Bearbeitungsrecht oder die zuständige Person
 * (Kanzleiperson mit Bezug). Eine außerplanmäßige Kontrolle muss
 * abgeschlossen sein.
 */
export async function erledigeFolge(
  ctx: DienstKontext,
  eingabe: FolgeAktion,
): Promise<FolgeErgebnis> {
  const x = pruefe(FolgeAktionSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx, zeitpunkt) => {
    const { e, folge: f } = await ladeFolge(ctx, mandantId, x.ereignisId, x.folgeId);
    if (!kannBearbeiten(ctx.akteur, mandantId) && !gleicheId(ctx.akteur.id, f.zustaendig)) {
      throw nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
    }
    pruefeOffen(e);
    if (f.status !== 'ANGELEGT') {
      throw new DienstFehler('KONFLIKT', 'Nur angelegte Folgen können erledigt werden.');
    }
    if (f.art === 'KONTROLLE_AUSSERPLANMAESSIG' && f.objektId) {
      const d = await tx.durchfuehrung.findFirst({
        where: { id: f.objektId, kontrolle: { programmId: e.programmId } },
        select: { status: true },
      });
      if (!d || !['OHNE_BEFUND', 'MIT_BEFUND', 'ENTFALLEN'].includes(d.status)) {
        throw new DienstFehler(
          'KONFLIKT',
          'Die außerplanmäßige Durchführung ist noch nicht abgeschlossen (gegengezeichnet).',
        );
      }
    }
    const risikoGesperrt = await sperreRisikoDerFolge(ctx, e, f);
    const standId = risikoGesperrt ? await neubewertungZurFolge(ctx, f, zeitpunkt) : null;
    const n = await tx.ereignisFolge.updateMany({
      where: { id: f.id, ereignisId: e.id, status: 'ANGELEGT' },
      data: {
        status: 'ERLEDIGT',
        erledigtAm: zeitpunkt,
        // Nachweis der Neubewertung wie bei `bewerte`: der neue Risikostand.
        ...(standId ? { objektId: standId } : {}),
      },
    });
    if (n.count !== 1) throw new DienstFehler('KONFLIKT', GEAENDERT);
    const protokoll: Protokoll[] = [
      {
        aktion: 'tcms.ereignis.folge_erledigt',
        objektTyp: 'EreignisFolge',
        objektId: f.id,
        programmId: e.programmId,
        detail: {
          ereignis: e.nummer,
          art: f.art,
          label: FOLGE_LABEL[f.art],
          ziel: f.ziel,
          ...(risikoGesperrt ? { neubewertet: standId !== null } : {}),
        },
      },
    ];
    const frei = await gibMarkierungFrei(ctx, e, f, `Ereignis ${e.nummer}`, risikoGesperrt);
    if (frei) protokoll.push(frei);
    return { wert: { id: f.id, status: 'ERLEDIGT' as const }, protokoll };
  });
}

export async function verwerfeFolge(
  ctx: DienstKontext,
  eingabe: FolgeVerwerfen,
): Promise<FolgeErgebnis> {
  const x = pruefe(FolgeVerwerfenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx, zeitpunkt) => {
    const { e, folge: f } = await ladeFolge(ctx, mandantId, x.ereignisId, x.folgeId);
    if (!kannBearbeiten(ctx.akteur, mandantId)) throw nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
    pruefeOffen(e);
    if (f.status !== 'VORGESCHLAGEN' && f.status !== 'ANGELEGT') {
      throw new DienstFehler('KONFLIKT', 'Die Folge ist bereits erledigt oder verworfen.');
    }
    if (f.art === 'FESTSTELLUNG_ANLEGEN' && f.objektId) {
      throw new DienstFehler(
        'KONFLIKT',
        'Die Feststellung ist angelegt; sie wird in S10 bearbeitet oder verworfen.',
      );
    }
    const protokoll: Protokoll[] = [];
    const start = await triageStart(ctx, e, zeitpunkt);
    if (start) protokoll.push(start);
    const risikoGesperrt = f.status === 'ANGELEGT' && (await sperreRisikoDerFolge(ctx, e, f));
    const n = await tx.ereignisFolge.updateMany({
      where: { id: f.id, ereignisId: e.id, status: f.status },
      data: { status: 'VERWORFEN' },
    });
    if (n.count !== 1) throw new DienstFehler('KONFLIKT', GEAENDERT);
    protokoll.push({
      aktion: 'tcms.ereignis.folge_verworfen',
      objektTyp: 'EreignisFolge',
      objektId: f.id,
      programmId: e.programmId,
      detail: {
        ereignis: e.nummer,
        art: f.art,
        label: FOLGE_LABEL[f.art],
        ziel: f.ziel,
        vorher: f.status,
        begruendung: x.begruendung,
      },
    });
    if (f.status === 'ANGELEGT') {
      const frei = await gibMarkierungFrei(
        ctx,
        e,
        f,
        `Folge verworfen (Ereignis ${e.nummer})`,
        risikoGesperrt,
      );
      if (frei) protokoll.push(frei);
    }
    return { wert: { id: f.id, status: 'VERWORFEN' as const }, protokoll };
  });
}

// ---------------------------------------------------------------------------
// Ereignis abschließen / verwerfen
// ---------------------------------------------------------------------------

/** Stand eines Ereignisses, den die Vorbedingungen der Abschluss-Schritte brauchen. */
export interface EreignisStand {
  status: string;
  verwerfenBegruendung: string | null;
  verwerfenBeantragtVon: string | null;
  folgen: readonly FolgeStand[];
}

interface FolgeStand {
  art: FolgeArt;
  status: 'VORGESCHLAGEN' | 'ANGELEGT' | 'ERLEDIGT' | 'VERWORFEN';
  /** Aus `folgenMitWirkung`. */
  wirkung: boolean;
}

/** Eine Folge mit fachlicher Wirkung ist angelegt oder erledigt (dann kein Verwerfen). */
function folgenMitWirkungUmgesetzt(e: EreignisStand): boolean {
  return e.folgen.some((f) => (f.status === 'ANGELEGT' || f.status === 'ERLEDIGT') && f.wirkung);
}

export type EreignisSchritt = 'abschliessen' | 'verwerfenBeantragen' | 'verwerfenBestaetigen';

/**
 * Vorbedingungen der Schritte „abschließen", „Verwerfen beantragen" und
 * „Verwerfen bestätigen" auf einem Stand des Ereignisses: zuerst das Recht
 * (`kannBearbeiten`, bei der Bestätigung zusätzlich die zweite Person; 403 mit
 * Grund), dann der Zustand (409). Einzige Quelle für die Operationen (unter
 * der Zeilensperre) und die Rechte-Kennzeichen des Details (`rechte`); null =
 * der Schritt ist möglich.
 */
export function hindernisEreignis(
  schritt: EreignisSchritt,
  a: Akteur,
  mandantId: string,
  e: EreignisStand,
): DienstFehler | null {
  if (!kannBearbeiten(a, mandantId)) return nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
  if (e.status === 'ERLEDIGT' || e.status === 'VERWORFEN') {
    return new DienstFehler('KONFLIKT', ABGESCHLOSSEN);
  }
  switch (schritt) {
    case 'abschliessen':
      if (!ereignisErledigt(e.folgen)) {
        return new DienstFehler(
          'KONFLIKT',
          'Noch nicht möglich: jede Folge muss erledigt oder begründet verworfen sein.',
        );
      }
      // Ohne erledigte Folge wäre das Abschließen ein Verwerfen – das braucht eine zweite Person.
      if (!e.folgen.some((f) => f.status === 'ERLEDIGT')) {
        return new DienstFehler(
          'KONFLIKT',
          'Keine Folge ist erledigt. Bitte „Ereignis verwerfen“ verwenden – das bestätigt eine zweite Person.',
        );
      }
      // Ebenso, wenn Folgen verworfen (oder Risikofolgen ohne Neubewertung erledigt)
      // sind und keine Folge mit Wirkung erledigt ist: Folgen ohne Wirkung (Hinweis,
      // Profil) erledigt jede bearbeitende Person ohne Nachweis, sie ersetzen die
      // zweite Person nicht.
      if (
        e.folgen.some(
          (f) =>
            f.status === 'VERWORFEN' ||
            (f.status === 'ERLEDIGT' && istRisikoFolge(f) && !f.wirkung),
        ) &&
        !e.folgen.some((f) => f.status === 'ERLEDIGT' && f.wirkung)
      ) {
        return new DienstFehler(
          'KONFLIKT',
          'Folgen sind verworfen oder ohne Neubewertung erledigt, eine erledigte Folge mit Nachweis fehlt. Bitte das Risiko neu bewerten oder „Ereignis verwerfen“ verwenden – das bestätigt eine zweite Person.',
        );
      }
      return null;
    case 'verwerfenBeantragen':
      if (e.verwerfenBegruendung) {
        return new DienstFehler('KONFLIKT', 'Das Verwerfen ist bereits beantragt.');
      }
      if (folgenMitWirkungUmgesetzt(e)) return new DienstFehler('KONFLIKT', FOLGEN_MIT_WIRKUNG);
      return null;
    case 'verwerfenBestaetigen':
      if (!e.verwerfenBegruendung) return new DienstFehler('KONFLIKT', KEIN_ANTRAG);
      if (!zweitePerson(a, antragsteller(e))) return nichtBerechtigt('VIER_AUGEN', ZWEITE_PERSON);
      // Dieselbe Vorbedingung wie beim Antrag, auf dem Stand unter der Sperre.
      if (folgenMitWirkungUmgesetzt(e)) return new DienstFehler('KONFLIKT', FOLGEN_MIT_WIRKUNG);
      return null;
  }
}

/**
 * Recht auf einen Schritt als Kennzeichen (wie die Rechte der Durchführung):
 * `verweigerung` ist der Grund des 403, den die Operation jetzt liefern
 * würde; null bei Erlaubnis oder wenn nur der Zustand entgegensteht (409).
 */
export function ereignisRecht(
  schritt: EreignisSchritt,
  a: Akteur,
  mandantId: string,
  e: EreignisStand,
): { erlaubt: boolean; verweigerung: VerweigerungGrund | null } {
  const h = hindernisEreignis(schritt, a, mandantId, e);
  return { erlaubt: h === null, verweigerung: h?.grund ?? null };
}

export async function schliesseEreignisAb(
  ctx: DienstKontext,
  eingabe: EreignisAktion,
): Promise<EreignisErgebnis> {
  const x = pruefe(EreignisAktionSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx, zeitpunkt) => {
    const e = await ladeGesperrt(ctx, mandantId, x.ereignisId);
    const hindernis = hindernisEreignis('abschliessen', ctx.akteur, mandantId, e);
    if (hindernis) throw hindernis;
    await tx.ereignis.update({
      where: { id: e.id },
      data: {
        status: 'ERLEDIGT',
        verwerfenBegruendung: null,
        verwerfenBeantragtVon: null,
        ...(e.triagiertVon ? {} : { triagiertVon: ctx.akteur.id, triagiertAm: zeitpunkt }),
      },
    });
    return {
      wert: ergebnis(e, 'ERLEDIGT'),
      protokoll: {
        aktion: 'tcms.ereignis.abgeschlossen',
        objektTyp: 'Ereignis',
        objektId: e.id,
        programmId: e.programmId,
        detail: { nummer: e.nummer, folgen: e.folgen.length },
      },
    };
  });
}

export async function beantrageEreignisVerwerfen(
  ctx: DienstKontext,
  eingabe: EreignisVerwerfenBeantragen,
): Promise<EreignisErgebnis> {
  const x = pruefe(EreignisVerwerfenBeantragenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx) => {
    const e = await ladeGesperrt(ctx, mandantId, x.ereignisId);
    const hindernis = hindernisEreignis('verwerfenBeantragen', ctx.akteur, mandantId, e);
    if (hindernis) throw hindernis;
    // Neue Kennung je Antrag: Die Bestätigung bindet sich an den gesehenen Antrag.
    const antragId = randomUUID();
    await tx.ereignis.update({
      where: { id: e.id },
      data: {
        verwerfenBegruendung: x.begruendung,
        verwerfenBeantragtVon: ctx.akteur.id,
        verwerfenAntragId: antragId,
      },
    });
    return {
      wert: ergebnis(e, e.status),
      protokoll: {
        aktion: 'tcms.ereignis.verwerfen_beantragt',
        objektTyp: 'Ereignis',
        objektId: e.id,
        programmId: e.programmId,
        detail: { nummer: e.nummer, begruendung: x.begruendung, antragId },
      },
    };
  });
}

/**
 * Antragsteller:in des offenen Antrags aus der gesperrten Ereignis-Zeile
 * (`verwerfenBeantragtVon`, nicht aus dem Audit). Ohne Wert ist keine
 * Bestätigung möglich (fail closed).
 */
function antragsteller(e: Pick<EreignisStand, 'verwerfenBeantragtVon'>): string | null {
  return e.verwerfenBeantragtVon;
}

/**
 * Bestätigt das Verwerfen (zweite Person). `antragId` ist die Kennung des
 * Antrags, den die Person gesehen hat (`verwerfenAntrag.antragId` im Detail):
 * Wurde der Antrag inzwischen zurückgezogen und neu gestellt, ergibt das
 * KONFLIKT. Verworfen werden die vorgeschlagenen Folgen und angelegte Folgen
 * ohne Wirkung (Folgen mit Wirkung schließen das Verwerfen aus).
 */
export async function bestaetigeEreignisVerwerfen(
  ctx: DienstKontext,
  eingabe: EreignisVerwerfenBestaetigen,
): Promise<EreignisErgebnis> {
  const x = pruefe(EreignisVerwerfenBestaetigenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx, zeitpunkt) => {
    const e = await ladeGesperrt(ctx, mandantId, x.ereignisId);
    const hindernis = hindernisEreignis('verwerfenBestaetigen', ctx.akteur, mandantId, e);
    if (hindernis) throw hindernis;
    if (!gleicheId(e.verwerfenAntragId, x.antragId)) throw new DienstFehler('KONFLIKT', GEAENDERT);
    const von = antragsteller(e);
    const offene = e.folgen.filter(
      (f) => f.status === 'VORGESCHLAGEN' || (f.status === 'ANGELEGT' && !f.wirkung),
    );
    if (offene.length > 0) {
      await tx.ereignisFolge.updateMany({
        where: {
          ereignisId: e.id,
          id: { in: offene.map((f) => f.id) },
          status: { in: ['VORGESCHLAGEN', 'ANGELEGT'] },
        },
        data: { status: 'VERWORFEN' },
      });
    }
    await tx.ereignis.update({
      where: { id: e.id },
      data: {
        status: 'VERWORFEN',
        ...(e.triagiertVon ? {} : { triagiertVon: ctx.akteur.id, triagiertAm: zeitpunkt }),
      },
    });
    return {
      wert: ergebnis(e, 'VERWORFEN'),
      protokoll: {
        aktion: 'tcms.ereignis.verwerfen_bestaetigt',
        objektTyp: 'Ereignis',
        objektId: e.id,
        programmId: e.programmId,
        detail: {
          nummer: e.nummer,
          beantragtVon: von,
          begruendung: e.verwerfenBegruendung,
          antragId: e.verwerfenAntragId,
          folgenVerworfen: offene.length,
          // Status je Folge davor, für frühere Stichtage (kern/rueckrechnung.ts).
          folgen: offene.map((f) => ({ id: f.id, vorher: f.status })),
        },
      },
    };
  });
}

export async function lehneEreignisVerwerfenAb(
  ctx: DienstKontext,
  eingabe: EreignisAktion,
): Promise<{ id: string; zurueckgezogen: boolean }> {
  const x = pruefe(EreignisAktionSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  return aendere(ctx, async (tx) => {
    const e = await ladeZumAendern(ctx, mandantId, x.ereignisId);
    if (!e.verwerfenBegruendung) throw new DienstFehler('KONFLIKT', KEIN_ANTRAG);
    const von = antragsteller(e);
    const zurueckgezogen = gleicheId(von, ctx.akteur.id);
    await tx.ereignis.update({
      where: { id: e.id },
      data: { verwerfenBegruendung: null, verwerfenBeantragtVon: null },
    });
    return {
      wert: { id: e.id, zurueckgezogen },
      protokoll: {
        aktion: 'tcms.ereignis.verwerfen_abgelehnt',
        objektTyp: 'Ereignis',
        objektId: e.id,
        programmId: e.programmId,
        detail: {
          nummer: e.nummer,
          beantragtVon: von,
          begruendung: e.verwerfenBegruendung,
          antragId: e.verwerfenAntragId,
          zurueckgezogen,
        },
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Ereignis manuell erfassen (Kanzlei)
// ---------------------------------------------------------------------------

export async function erfasseEreignis(
  ctx: DienstKontext,
  eingabe: EreignisErfassen,
): Promise<EreignisErfasst> {
  const x = pruefe(EreignisErfassenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  if (!EREIGNISTYPEN.some((t) => t.code === x.typ)) {
    const text = 'Unbekannter Ereignistyp.';
    throw new DienstFehler('UNGUELTIG', text, { typ: [text] });
  }
  const datum = alsTag(x.datum);
  pruefeEreignisDatum(
    datum,
    heuteDatum(ctx.uhr),
    'Bitte das Datum prüfen (höchstens zwei Jahre vor oder nach heute).',
  );
  return aendere(ctx, async (tx, zeitpunkt) => {
    await pruefeMandant(tx, mandantId);
    if (!kannBearbeiten(ctx.akteur, mandantId)) throw nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
    const programm = await programmVon(tx, mandantId);
    if (!programm) throw new DienstFehler('NICHT_GEFUNDEN', KEIN_PROGRAMM);
    const neu = await legeEreignisAn(tx, {
      programmId: programm.id,
      typ: x.typ,
      titel: x.titel,
      beschreibung: x.beschreibung,
      quelle: x.quelle,
      gemeldetVon: ctx.akteur.id,
      ereignisDatum: datum,
      zeitpunkt,
    });
    return {
      wert: neu,
      protokoll: {
        aktion: 'tcms.ereignis.erfasst',
        objektTyp: 'Ereignis',
        objektId: neu.id,
        programmId: programm.id,
        detail: { nummer: neu.nummer, typ: x.typ, quelle: x.quelle, folgen: neu.folgen },
      },
    };
  });
}
