// =============================================================================
// Nur für Tests: ein Programm über den echten Einrichtungsassistenten in einem
// frischen Tenant, eine stellbare Uhr je Welt und die Schritte einer
// Durchführung über die Service-Operationen (Laufzeitrolle tcms_app, RLS aktiv).
// Für Abläufe über Monate, die die Fixture mit fester Uhr nicht abbildet.
// =============================================================================

import { randomBytes, randomUUID } from 'node:crypto';
import type { Akteur } from '@tcms/contract';
import { mitTenant, type PrismaClient, type Tx } from '@tcms/db';
import { isoDatum, kalendertag, type GovernanceTyp, type Schaden } from '@tcms/domain';
import type { Reichweite, Wahrscheinlichkeit } from '@tcms/domain';
import { verweisAblage } from '../../../ablage';
import { ladeKontext } from '../../../kern/tcms-kontext';
import { imDienst, keinPersonenVerzeichnis, type DienstKontext, type Uhr } from '../../../kontext';
import { ladeDurchfuehrung } from '../../durchfuehrung/lesen';
import * as D from '../../durchfuehrung/operationen';
import { inhaltMerkmal } from '../../durchfuehrung/werte';
import {
  legeProgrammAn as legeVersion1An,
  speichereEinrichtungsschritt,
} from '../../programm-beschreibung/einrichtung';
import { neuerEntwurf } from '../../programm-beschreibung/entwurf';
import {
  baueWelt,
  kanzlei,
  kontakt,
  TEST_CODES,
  type Welt,
} from '../../programm-beschreibung/testwelt';
import { risikoNeuBewerten } from '../risiken';
import { BEGRUENDUNG, testProfil } from './fixture';

export interface Ablauf extends Welt {
  mandant: string;
  programm: string;
  /** Uhr stellen; danach läuft sie in echter Geschwindigkeit weiter. */
  stelle(iso: string): void;
  uhr: Uhr;
}

export interface EinrichtungOpt {
  /** Tag der Einrichtung (Uhrzeit 09:00 UTC) und Zeiträume als Kalendertage. */
  am: string;
  stichtag: string;
  ab: string;
  bis: string;
  /** Vorgeschlagene Risiken, die Version 1 begründet ablehnt. */
  ablehnen?: string[];
}

export const btVon = (w: Ablauf): Akteur =>
  kanzlei(w, w.bt, w.mandant, { bt: true, zustaendig: true });
export const hbVon = (w: Ablauf): Akteur => kanzlei(w, w.hb, w.mandant, { hb: true });
/** Zweite Person der Kanzlei mit Bearbeitungsrecht (Kanzleileitung). */
export const leitungVon = (w: Ablauf): Akteur => kanzlei(w, w.dritte, w.mandant, { admin: true });

export function im<T>(
  w: Ablauf,
  a: Akteur,
  fn: (ctx: DienstKontext) => Promise<T>,
  client?: PrismaClient,
): Promise<T> {
  const ports = {
    uhr: w.uhr,
    personen: keinPersonenVerzeichnis,
    ablage: verweisAblage,
    codes: TEST_CODES,
  };
  return imDienst(a, ports, fn, client ? { client } : undefined);
}

export const lies = <T>(w: Ablauf, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  mitTenant(w.tenantId, fn);

/** Neuer Tenant mit Version 1 über alle fünf Schritte des Assistenten. */
export async function richteEin(o: EinrichtungOpt): Promise<Ablauf> {
  let basis = Date.parse(`${o.am}T09:00:00.000Z`);
  let start = Date.now();
  const jetzt = () => new Date(basis + (Date.now() - start));
  const welt = await baueWelt();
  const w: Ablauf = {
    ...welt,
    mandant: welt.mandantA,
    programm: '',
    uhr: { jetzt, heute: () => kalendertag(jetzt()) },
    stelle: (iso) => {
      basis = Date.parse(iso);
      start = Date.now();
    },
  };
  const kopf = {
    mandantId: w.mandant,
    ziel: 'weiter' as const,
    personen: { berufstraegerId: w.bt, bearbeitungId: w.hb, kanzlei: [w.bt, w.hb, w.dritte] },
  };
  type Schritt = Parameters<typeof speichereEinrichtungsschritt>[1];
  const schritt = (s: Pick<Schritt, 'schritt' | 'daten'>) =>
    im(w, btVon(w), (ctx) => speichereEinrichtungsschritt(ctx, { ...kopf, ...s } as Schritt));
  await schritt({
    schritt: 1,
    daten: {
      teilbereich: {
        name: 'Umsatzsteuer E-Commerce',
        abgrenzung: 'Umsatzsteuerliche Pflichten aus dem Onlinehandel samt Marktplätzen.',
        einschluesse: ['Onlineshop'],
        ausschluesse: [],
      },
      zeitraum: {
        angemessenheitStichtag: o.stichtag,
        wirksamAb: o.ab,
        wirksamBis: o.bis,
        erklaerungsTurnus: 'MONATLICH',
      },
    },
  });
  await schritt({ schritt: 2, daten: { profil: testProfil() } });
  await schritt({
    schritt: 3,
    daten: {
      ziele: neuerEntwurf(new Date(`${o.am}T00:00:00.000Z`), w.gv).ziele,
      freigabe: { anfordern: false, empfaengerId: null },
    },
  });
  await schritt({
    schritt: 4,
    daten: {
      risiken: Object.fromEntries(
        (o.ablehnen ?? []).map((c) => [c, { uebernehmen: false, begruendung: BEGRUENDUNG }]),
      ),
    },
  });
  const v1 = await im(w, btVon(w), (ctx) =>
    legeVersion1An(ctx, {
      mandantId: w.mandant,
      daten: { kontrollen: {} },
      personen: kopf.personen,
    }),
  );
  w.programm = v1.programmId;
  return w;
}

/** Hält eine Zeilensperre in eigener Verbindung bis zum Aufruf des Ergebnisses. */
export async function halte(
  w: Ablauf,
  client: PrismaClient,
  sperre: (tx: Tx) => Promise<unknown>,
): Promise<() => Promise<void>> {
  let loslassen!: () => void;
  const schranke = new Promise<void>((r) => (loslassen = r));
  let gehalten!: () => void;
  const haelt = new Promise<void>((r) => (gehalten = r));
  const halter = mitTenant(
    w.tenantId,
    async (tx) => {
      await sperre(tx);
      gehalten();
      await schranke;
    },
    { client, timeoutMs: 30_000 },
  );
  await Promise.race([haelt, halter]);
  return async () => {
    loslassen();
    await halter;
  };
}

export const kontext = async (w: Ablauf, stand?: string) => {
  const k = await im(w, btVon(w), (ctx) =>
    ladeKontext(ctx, { mandantId: w.mandant, ...(stand ? { stand } : {}) }),
  );
  if (!k) throw new Error('Kein Kontext');
  return k;
};

export const risikoVon = (w: Ablauf, code: string) =>
  lies(w, (tx) =>
    tx.risiko.findFirstOrThrow({
      where: { code },
      include: { staende: { where: { gueltigBis: null } } },
    }),
  );
export const kontrolleVon = (w: Ablauf, code: string) =>
  lies(w, (tx) =>
    tx.kontrolle.findFirstOrThrow({
      where: { code },
      include: { staende: { where: { gueltigBis: null } } },
    }),
  );
/** Durchführungen einer Kontrolle nach Periode. */
export const planVon = (w: Ablauf, code: string) =>
  lies(w, (tx) =>
    tx.durchfuehrung.findMany({
      where: { kontrolle: { code } },
      orderBy: [{ periodeVon: 'asc' }, { periodeBis: 'asc' }, { id: 'asc' }],
    }),
  );
/** Kurzform „Bezeichnung:Status:Fälligkeit" je Durchführung. */
export const planText = async (w: Ablauf, code: string) =>
  (await planVon(w, code)).map((d) => `${d.periodeLabel}:${d.status}:${isoDatum(d.faelligAm)}`);

export async function bewerteNeu(
  w: Ablauf,
  code: string,
  x: { s: Schaden; w: Wahrscheinlichkeit; r: Reichweite; gt: GovernanceTyp },
) {
  const r = await risikoVon(w, code);
  return im(w, hbVon(w), (ctx) =>
    risikoNeuBewerten(ctx, {
      mandantId: w.mandant,
      risikoId: r.id,
      standId: r.staende[0]!.id,
      ...x,
      begruendung: BEGRUENDUNG,
    }),
  );
}

/** Beginnen, Nachweise, Werte und Einreichen durch die zuständige Person. */
export async function reicheEin(w: Ablauf, id: string, ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND') {
  const d = await lies(w, (tx) =>
    tx.durchfuehrung.findUniqueOrThrow({
      where: { id },
      include: {
        kontrolleStand: true,
        kontrolle: { include: { staende: { where: { gueltigBis: null } } } },
      },
    }),
  );
  const z = d.kontrolle.staende[0]!;
  const a =
    z.partei === 'MANDANT'
      ? kontakt(w, z.durchfuehrendId!, w.mandant)
      : z.durchfuehrendId === w.bt
        ? btVon(w)
        : hbVon(w);
  const ziel = { mandantId: w.mandant, durchfuehrungId: id };
  if (d.status === 'GEPLANT') await im(w, a, (ctx) => D.beginneDurchfuehrung(ctx, ziel));
  for (let i = 0; i < d.kontrolleStand.mindestNachweise; i++) {
    const verweis = {
      dokumentId: randomUUID(),
      dateiname: `Beleg-${i}.pdf`,
      mime: 'application/pdf',
      groesse: 100,
      sha256: randomBytes(32).toString('hex'),
    };
    await im(w, a, (ctx) => D.haengeNachweisAn(ctx, { ...ziel, verweis }));
  }
  const vorher = await lies(w, (tx) => tx.durchfuehrung.findUniqueOrThrow({ where: { id } }));
  const kennzahlen = d.kontrolleStand.kennzahlen as unknown as {
    key: string;
    sollEur: number | null;
    differenzAus?: unknown;
  }[];
  const gespeichert = await im(w, a, (ctx) =>
    D.speichereDurchfuehrung(ctx, {
      ...ziel,
      schritte: (d.kontrolleStand.schritte as unknown[]).map(() => ({
        erledigt: true,
        kommentar: '',
      })),
      werte: kennzahlen.map((k) => ({
        key: k.key,
        wert: k.differenzAus ? null : (k.sollEur ?? 100),
        bemerkung: 'geprüft',
        erklaert: true,
      })),
      ergebnis,
      ergebnisKommentar:
        ergebnis === 'MIT_BEFUND' ? 'Abweichung festgestellt, siehe beigefügten Beleg.' : null,
      bisher: inhaltMerkmal(vorher),
    }),
  );
  await im(w, a, (ctx) => D.reicheDurchfuehrungEin(ctx, { ...ziel, bisher: gespeichert.inhalt }));
  if (z.gegenzeichnungMandant) {
    const { fassung } = await im(w, btVon(w), (ctx) => ladeDurchfuehrung(ctx, ziel));
    await im(w, kontakt(w, z.vertretungId!, w.mandant), (ctx) =>
      D.bestaetigeDurchfuehrung(ctx, { ...ziel, bisher: fassung }),
    );
  }
}

/** Reicht ein und zeichnet gegen; mit Befund entsteht die Feststellung zu `risikoIds`. */
export async function schliesseAb(
  w: Ablauf,
  id: string,
  ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND',
  risikoIds: string[] = [],
) {
  await reicheEin(w, id, ergebnis);
  const ziel = { mandantId: w.mandant, durchfuehrungId: id };
  const { fassung } = await im(w, btVon(w), (ctx) => ladeDurchfuehrung(ctx, ziel));
  return im(w, btVon(w), (ctx) =>
    D.gegenzeichneDurchfuehrung(ctx, {
      ...ziel,
      bisher: fassung,
      ...(ergebnis === 'MIT_BEFUND'
        ? {
            feststellung: {
              titel: 'Befund aus der Kontrolle',
              sachverhalt: 'Bei der Kontrolle wurde eine Abweichung festgestellt.',
              klasse: 'DURCHFUEHRUNGSMANGEL' as const,
              schwere: 'GERING' as const,
              auswirkung: 'NEIN' as const,
              risikoIds,
            },
          }
        : {}),
    }),
  );
}

export const durchfuehrungId = async (w: Ablauf, code: string, label: string) =>
  (
    await lies(w, (tx) =>
      tx.durchfuehrung.findFirstOrThrow({ where: { kontrolle: { code }, periodeLabel: label } }),
    )
  ).id;
