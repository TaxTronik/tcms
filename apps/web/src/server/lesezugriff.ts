import 'server-only';
import { DienstFehler } from '@tcms/contract';
import { imDienst, type DienstKontext } from '@tcms/service';
import { DEMO_PORTS } from './demo';
import { demoAkteur } from './sitzung';

// =============================================================================
// Lesen der Demo über die Lader aus @tcms/service und Abbildung der Antwort
// (ISO-Texte) in die Anzeigeform (Date). Rechte, Stichtag und Maskierung prüft
// ausschließlich der Service.
// =============================================================================

/** Lesen im Dienstkontext der angemeldeten Person; ohne Sitzung oder Leserecht: null. */
export async function liesImDienst<T>(
  mandantId: string,
  fn: (ctx: DienstKontext) => Promise<T>,
): Promise<T | null> {
  const akteur = await demoAkteur(mandantId);
  if (!akteur) return null;
  try {
    return await imDienst(akteur, DEMO_PORTS, fn);
  } catch (e) {
    if (e instanceof DienstFehler && e.code === 'NICHT_GEFUNDEN') return null;
    throw e;
  }
}

/** Zeitpunkt oder Kalendertag (UTC-Mitternacht) einer Antwort. */
export const datum = (iso: string): Date => new Date(iso);
export const datumOder = (iso: string | null | undefined): Date | null => (iso ? datum(iso) : null);

/** Antwort des Service mit den genannten Zeitangaben als `Date`. */
export type MitDatum<T, K extends keyof T> = Omit<T, K> & {
  [F in K]: null extends T[F] ? Date | null : Date;
};
