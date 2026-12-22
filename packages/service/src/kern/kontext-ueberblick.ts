// =============================================================================
// Aktuelle Kontexte vieler Mandanten für die mandantenübergreifenden Listen
// (Portfolio, Arbeitskorb). Gerechnet wird mit derselben Funktion wie im
// Kontext eines Mandanten (`berechne`, kern/tcms-kontext.ts), gelesen nur, was
// die Listen ausgeben (`ladeRohdaten`): ohne Texte, Schritte, Kennzahlen,
// Abschnitte, Länder und Nachweise. Werte, die davon abhingen, stehen nicht in
// `UeberblickKontext` bzw. `AufgabenKontext` und sind für die Listen nicht
// lesbar. `kontext-ueberblick.db.test.ts` vergleicht beide Wege.
//
// Dauer: Der nächste Block wird gelesen, während dieser rechnet, und nach jedem
// Mandanten darf die Ereignisschleife weiterlaufen (`takt`). Wartet niemand mehr
// auf das Ergebnis (`ctx.abbruch`), endet das Lesen vor dem nächsten Block.
// =============================================================================

import type { Akteur } from '@tcms/contract';
import type { DienstKontext } from '../kontext';
import { kannLesen } from '../rechte';
import { ladeKontaktRollen } from '../rollen';
import { ladeRohdaten, leseProgramm, type Umfang } from './kontext-rohdaten';
import { KEINE_FRUEHEREN, KEINE_SPAETEREN } from './rueckrechnung';
import { takt } from './takt';
import {
  berechne,
  KEINE_NACHWEISE,
  type DurchfuehrungView,
  type EreignisView,
  type FeststellungMaskiert,
  type FeststellungView,
  type KontrolleView,
  type RisikoView,
  type TcmsKontext,
} from './tcms-kontext';
import { heuteDatum } from './zeit';

type Programm = NonNullable<TcmsKontext['programm']>;

/** Kennzahlen eines Mandanten für das Portfolio. */
export interface UeberblickKontext
  extends Pick<TcmsKontext, 'mandant' | 'appetit' | 'aktivePhase' | 'prueflast'> {
  programm: Pick<
    Programm,
    'id' | 'status' | 'paketVersion' | 'version1Am' | 'wirksamAb' | 'wirksamBis'
  > | null;
  teilbereich: { name: string } | null;
  zeitraum: Pick<NonNullable<TcmsKontext['zeitraum']>, 'monat' | 'monate'> | null;
  risiken: Pick<RisikoView, 'id' | 'code' | 'ueberAppetit'>[];
  durchfuehrungen: Pick<
    DurchfuehrungView,
    'id' | 'code' | 'titel' | 'periodeLabel' | 'faelligAm' | 'anzeige'
  >[];
  feststellungen: (
    | Pick<FeststellungView, 'maskiert' | 'id' | 'status' | 'schwere' | 'p153Offen'>
    | FeststellungMaskiert
  )[];
  /** Nur neue Ereignisse. */
  ereignisse: Pick<EreignisView, 'id' | 'status'>[];
}

/** Offene Vorgänge eines Mandanten für den Arbeitskorb. */
export interface AufgabenKontext extends Pick<TcmsKontext, 'mandant'> {
  programm: Pick<Programm, 'id'> | null;
  risiken: (Pick<RisikoView, 'id' | 'code' | 'titel' | 'freigabe' | 'freigabeEingereichtVon'> & {
    /** Ohne `ueberholt`: Der Vergleich braucht den Betriebsstand aus allen Durchführungen. */
    uebersteuerungen: Omit<RisikoView['uebersteuerungen'][number], 'ueberholt'>[];
  })[];
  kontrollen: Pick<
    KontrolleView,
    | 'id'
    | 'code'
    | 'titel'
    | 'standId'
    | 'version'
    | 'partei'
    | 'durchfuehrendId'
    | 'vertretungId'
    | 'gegenzeichnerId'
    | 'gegenzeichnungMandant'
    | 'abweichung'
    | 'ableitung'
  >[];
  /** Nur offene, geplante erst ab `VORLAUF_TAGE` vor der Fälligkeit; ohne Zahl der Nachweise. */
  durchfuehrungen: Pick<
    DurchfuehrungView,
    | 'id'
    | 'kontrolleId'
    | 'code'
    | 'titel'
    | 'periodeLabel'
    | 'periodeBis'
    | 'faelligAm'
    | 'status'
    | 'anzeige'
    | 'anlass'
    | 'durchfuehrendId'
    | 'durchgefuehrtVon'
    | 'mandantBestaetigtVon'
    | 'eingereichtAm'
    | 'mindestNachweise'
    | 'schluessel'
  >[];
  feststellungen: (
    | Pick<
        FeststellungView,
        | 'maskiert'
        | 'id'
        | 'nummer'
        | 'titel'
        | 'schwere'
        | 'auswirkung'
        | 'vertraulich'
        | 'erfasstAm'
        | 'p153Offen'
      >
    | FeststellungMaskiert
  )[];
  /** Nur neue Ereignisse. */
  ereignisse: Pick<
    EreignisView,
    'id' | 'nummer' | 'typ' | 'titel' | 'quelle' | 'gemeldetVon' | 'gemeldetAm' | 'status'
  >[];
  beschreibungen: Pick<
    TcmsKontext['beschreibungen'][number],
    'id' | 'nummer' | 'status' | 'reviewAngefordertVon' | 'reviewAngefordertAm'
  >[];
}

/** Zugang zu einem Mandanten in einem mandantenübergreifenden Lesepfad. */
export interface KontextZugang {
  mandantId: string;
  /** Akteur mit Bezug auf genau diesen Mandanten (Rechte und Maskierung). */
  akteur: Akteur;
}

/** Mandanten je Block (eine Abfrage je Block; begrenzt Speicher und Dauer einer Anweisung). */
export const KONTEXT_BLOCK = 50;

interface Optionen {
  blockGroesse?: number;
}

/**
 * Ruft `fn` je Mandant mit den Kennzahlen des aktuellen Stands auf (Portfolio).
 * Rechte je Mandant wie `ladeKontext` (`kannLesen` und Maskierung mit dem
 * Akteur des Zugangs); Mandanten ohne Leserecht, unbekannte oder doppelte
 * werden ausgelassen, ohne das zu verraten. `Mandant.aktiv` wirkt hier wie
 * überall nicht: Welche Mandanten eine Person betreut, bestimmt allein die
 * kanzleikonsole (Liste und `cli`, ADR 0001 §5). Namen werden nicht aufgelöst.
 */
export function jeUeberblickKontext(
  ctx: DienstKontext,
  zugaenge: readonly KontextZugang[],
  fn: (k: UeberblickKontext, akteur: Akteur) => void,
  opts: Optionen = {},
): Promise<void> {
  return jeKontext(ctx, zugaenge, 'KENNZAHLEN', fn, opts);
}

/** Wie `jeUeberblickKontext`, aber mit den offenen Vorgängen je Mandant (Arbeitskorb). */
export function jeAufgabenKontext(
  ctx: DienstKontext,
  zugaenge: readonly KontextZugang[],
  fn: (k: AufgabenKontext, akteur: Akteur) => void,
  opts: Optionen = {},
): Promise<void> {
  return jeKontext(ctx, zugaenge, 'AUFGABEN', fn, opts);
}

async function jeKontext(
  ctx: DienstKontext,
  zugaenge: readonly KontextZugang[],
  umfang: Umfang,
  fn: (k: TcmsKontext, akteur: Akteur) => void,
  opts: Optionen,
): Promise<void> {
  const groesse = Math.max(1, Math.min(opts.blockGroesse ?? KONTEXT_BLOCK, KONTEXT_BLOCK));
  const rollen = await ladeKontaktRollen(ctx.tx, ctx.akteur);
  const zugangJe = new Map<string, Akteur>();
  for (const z of zugaenge) {
    const id = z.mandantId.toLowerCase();
    if (!zugangJe.has(id) && kannLesen(z.akteur, id, rollen)) zugangJe.set(id, z.akteur);
  }
  const heute = heuteDatum(ctx.uhr);
  const ids = [...zugangJe.keys()];
  const lade = (i: number) => {
    if (i >= ids.length) return null;
    const block = ladeRohdaten(ctx.tx, ids.slice(i, i + groesse), umfang, heute);
    // Der Fehler kommt beim `await` unten an; bis dahin ist er nicht „unbehandelt".
    block.catch(() => {});
    return block;
  };
  const atme = takt();
  let naechster = lade(0);
  try {
    for (let i = 0; naechster; i += groesse) {
      ctx.abbruch?.throwIfAborted();
      const { mandanten, programme } = await naechster;
      // Der nächste Block wird gelesen, während dieser rechnet.
      naechster = lade(i + groesse);
      for (const m of mandanten) {
        const akteur = zugangJe.get(m.id)!;
        const roh = programme.get(m.id);
        fn(
          berechne(
            { heute, stand: heute, historisch: false },
            akteur,
            m,
            [],
            roh === undefined ? null : leseProgramm(roh),
            KEINE_SPAETEREN,
            KEINE_FRUEHEREN,
            KEINE_NACHWEISE,
          ),
          akteur,
        );
        await atme();
      }
    }
  } finally {
    // Nie mit laufender Abfrage enden: Die Transaktion schließt danach.
    await naechster?.catch(() => {});
  }
}
