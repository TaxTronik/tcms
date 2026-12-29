// Dienstunabhängiges Signieren und Prüfen (`akteur-jws.ts`) und die Basis von
// Fehlerobjekt und Dienstfehler (`fehler-basis.ts`): Beide Dateien übernehmen
// andere Dienste (fibu) als vendorte Kopie. Geprüft werden deshalb ihre
// Eigenständigkeit (keine Importe aus diesem Paket außer `./json`) und dass
// Profil bzw. Grundlisten wirklich gelten – nicht die des Tax-CMS. Das Verhalten
// des Tax-CMS-Profils prüft `signatur.test.ts` unverändert.

import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AKTEUR_ARTEN,
  AKTEUR_MAX_BYTES,
  AKTEUR_MAX_VORLAUF_S,
  AKTEUR_TYP,
  AkteurClaimsSchema,
} from '../akteur';
import {
  AnfrageBindungSchema,
  akteurProfil,
  bodySha256,
  parseSchluesselListe,
  pruefeMitProfil,
  signiereMitProfil,
  type AkteurProfilAngaben,
  type AkteurSchluesselListe,
} from '../akteur-jws';
import {
  DienstFehlerBasis,
  fehlerSchemaMit,
  umschlagSchema,
  type FehlerCode,
  type FehlerGruende,
} from '../fehler-basis';
import { DienstFehler, nichtBerechtigt, TCMS_AKTEUR_PROFIL, signiereAkteur } from '../index';

const JETZT = new Date('2026-10-19T10:00:00.000Z');
const JETZT_S = JETZT.getTime() / 1000;
const PFAD = '/v1/probe/1?x=1';
const BODY = new TextEncoder().encode('{"a":1}');
const schluessel = generateKeyPairSync('ed25519');
const SCHLUESSEL: AkteurSchluesselListe = new Map([
  ['kk-a', { aufrufer: 'probe', arten: ['EINS'], schluessel: schluessel.publicKey }],
]);

const ProbeClaimsSchema = z
  .object({
    iss: z.literal('probe'),
    iat: z.number().int().positive(),
    exp: z.number().int().positive(),
    knd: z.enum(['EINS', 'ZWEI']),
    sub: z.string().max(4000),
    req: AnfrageBindungSchema,
  })
  .strict();
type ProbeClaims = z.infer<typeof ProbeClaimsSchema>;

const ANGABEN: AkteurProfilAngaben<ProbeClaims> = {
  typ: 'probe-akteur+jwt',
  claimsSchema: ProbeClaimsSchema,
  arten: ['EINS', 'ZWEI'],
  artenNurAllein: ['ZWEI'],
  maxBytes: 1024,
  maxVorlaufS: 5,
};
const PROBE = akteurProfil(ANGABEN);

function claims(over: Partial<ProbeClaims> = {}): ProbeClaims {
  return {
    iss: 'probe',
    iat: JETZT_S - 5,
    exp: JETZT_S + 55,
    knd: 'EINS',
    sub: 'p-1',
    req: { m: 'POST', p: PFAD, b: bodySha256(BODY) },
    ...over,
  };
}

function signiere(c = claims(), profil = PROBE): string {
  return signiereMitProfil(profil, c, { kid: 'kk-a', privateKey: schluessel.privateKey });
}

const OPTS = {
  schluessel: SCHLUESSEL,
  aufrufer: 'probe',
  jetzt: JETZT,
  anfrage: { methode: 'POST', pfad: PFAD, bodySha256: bodySha256(BODY) },
};

function pruefe(t: string, profil = PROBE) {
  return pruefeMitProfil(profil, t, OPTS);
}

function grund(t: string, profil = PROBE): string {
  const e = pruefe(t, profil);
  if (e.ok) throw new Error('Token wurde akzeptiert');
  return e.grund;
}

/**
 * Fehler eines Aufrufs als Objekt (eigene Meldungen dieses Moduls, ohne
 * Datenbank); scheitert, wenn nichts oder kein `Error` geworfen wird.
 */
function fehlerVon(aufruf: () => unknown): Error {
  try {
    aufruf();
  } catch (e) {
    if (e instanceof Error) return e;
    throw new Error('kein Error geworfen');
  }
  throw new Error('nichts geworfen');
}

/** Import-Ziele einer Quelldatei (statisch, `from '…'`). */
function importe(datei: string): string[] {
  const text = readFileSync(new URL(`../${datei}`, import.meta.url), 'utf8');
  return [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+'([^']+)'/gms)].map((m) => m[1]!);
}

describe('Eigenständigkeit der kopierbaren Dateien', () => {
  it('akteur-jws.ts importiert nur node:crypto, zod und ./json', () => {
    expect(new Set(importe('akteur-jws.ts'))).toEqual(new Set(['node:crypto', 'zod', './json']));
  });

  it('fehler-basis.ts importiert nur zod', () => {
    expect(importe('fehler-basis.ts')).toEqual(['zod']);
  });

  it('json.ts importiert nichts aus dem Paket, zeichen.ts nur ./basis', () => {
    const ausDemPaket = (datei: string) => importe(datei).filter((z) => z.startsWith('.'));
    expect(ausDemPaket('json.ts')).toEqual([]);
    expect(ausDemPaket('zeichen.ts')).toEqual(['./basis']);
  });

  it('basis.ts importiert nichts (auch Client-Komponenten laden es)', () => {
    expect(importe('basis.ts')).toEqual([]);
  });
});

describe('akteurProfil', () => {
  it('friert ein geprüftes Profil ein', () => {
    expect(Object.isFrozen(PROBE)).toBe(true);
    expect([PROBE.typ, PROBE.maxBytes, PROBE.maxVorlaufS]).toEqual(['probe-akteur+jwt', 1024, 5]);
  });

  it('weist einen typ ohne die Form <name>+jwt ab', () => {
    for (const typ of ['', 'probe', 'probe+JWT', 'Probe+jwt', 'pro be+jwt', '+jwt', 'a.b+jwt']) {
      const e = fehlerVon(() => akteurProfil({ ...ANGABEN, typ }));
      expect(e.message, typ).toBe('Akteursprofil: typ hat nicht die Form <name>+jwt');
    }
  });

  it('weist Grenzen außerhalb der Bereiche ab', () => {
    for (const maxBytes of [255, 65537, 1024.5, Number.NaN, -1]) {
      const e = fehlerVon(() => akteurProfil({ ...ANGABEN, maxBytes }));
      expect(e.message, String(maxBytes)).toBe('Akteursprofil: maxBytes außerhalb 256 bis 65536');
    }
    for (const maxVorlaufS of [-1, 301, 1.5, Number.NaN]) {
      const e = fehlerVon(() => akteurProfil({ ...ANGABEN, maxVorlaufS }));
      expect(e.message, String(maxVorlaufS)).toBe('Akteursprofil: maxVorlaufS außerhalb 0 bis 300');
    }
  });

  it('weist ein claimsSchema ab, das kein zod-Schema ist', () => {
    const ohne = { ...ANGABEN, claimsSchema: {} as unknown as typeof ProbeClaimsSchema };
    const e = fehlerVon(() => akteurProfil(ohne));
    expect(e.message).toBe('Akteursprofil: claimsSchema ist kein zod-Schema');
  });

  it('weist leere, doppelte und falsch geschriebene Akteursarten ab', () => {
    const mit = (arten: string[], artenNurAllein: string[] = []) =>
      fehlerVon(() =>
        akteurProfil({ ...ANGABEN, arten, artenNurAllein } as unknown as typeof ANGABEN),
      ).message;
    for (const arten of [[], ['eins'], ['EINS', 'A+B'], ['EINS', '']]) {
      expect(mit(arten), arten.join()).toBe(
        'Akteursprofil: arten leer oder nicht in Großbuchstaben',
      );
    }
    const doppelt = 'Akteursprofil: arten doppelt oder artenNurAllein unbekannt';
    expect(mit(['EINS', 'EINS'])).toBe(doppelt);
    expect(mit(['EINS'], ['ZWEI'])).toBe(doppelt);
  });

  it('das Profil des Tax-CMS trägt dessen Konstanten', () => {
    expect([
      TCMS_AKTEUR_PROFIL.typ,
      TCMS_AKTEUR_PROFIL.maxBytes,
      TCMS_AKTEUR_PROFIL.maxVorlaufS,
      TCMS_AKTEUR_PROFIL.claimsSchema,
    ]).toEqual([AKTEUR_TYP, AKTEUR_MAX_BYTES, AKTEUR_MAX_VORLAUF_S, AkteurClaimsSchema]);
    expect(TCMS_AKTEUR_PROFIL.arten).toEqual(AKTEUR_ARTEN);
    expect(TCMS_AKTEUR_PROFIL.artenNurAllein).toEqual(['MANDANT']);
  });
});

describe('signiereMitProfil und pruefeMitProfil', () => {
  it('prüft ein Token des eigenen Profils und gibt die Claims zurück', () => {
    expect(pruefe(signiere())).toEqual({ ok: true, claims: claims() });
  });

  it('setzt den typ des Profils in den Header', () => {
    const header = JSON.parse(Buffer.from(signiere().split('.')[0]!, 'base64url').toString());
    expect(header).toEqual({ alg: 'EdDSA', typ: 'probe-akteur+jwt', kid: 'kk-a' });
  });

  it('weist ein Token eines anderen Profils am Header ab (typ), in beide Richtungen', () => {
    const tcms = signiereAkteur(
      {
        iss: 'kanzleikonsole',
        aud: 'tcms',
        iat: JETZT_S - 5,
        exp: JETZT_S + 55,
        jti: 'abcdefghijklmnopqrstuv',
        tnt: '11111111-1111-4111-8111-111111111111',
        sub: '22222222-2222-4222-8222-222222222222',
        knd: 'SYSTEM',
        nam: 'Zustellung',
        req: { m: 'POST', p: PFAD, b: bodySha256(BODY) },
      },
      { kid: 'kk-a', privateKey: schluessel.privateKey },
    );
    expect(grund(tcms)).toBe('HEADER');
    expect(pruefeMitProfil(TCMS_AKTEUR_PROFIL, signiere(), OPTS)).toEqual({
      ok: false,
      grund: 'HEADER',
    });
  });

  it('prüft die Claims mit dem Schema des Profils (gleicher typ, anderes Schema)', () => {
    const anders = akteurProfil({
      ...ANGABEN,
      claimsSchema: ProbeClaimsSchema.refine((c) => c.sub.startsWith('anders-')),
    });
    expect(grund(signiere(), anders)).toBe('CLAIMS');
    expect(() => signiere(claims(), anders)).toThrow();
  });

  it('gilt maxBytes des Profils beim Signieren und beim Prüfen', () => {
    const gross = claims({ sub: 'x'.repeat(900) });
    const e = fehlerVon(() => signiere(gross));
    expect(e.message).toBe('Akteursbestätigung: größer als 1 KiB');
    const weit = akteurProfil({ ...ANGABEN, maxBytes: 4096 });
    const t = signiere(gross, weit);
    expect(t.length).toBeGreaterThan(1024);
    expect(pruefe(t, weit).ok).toBe(true);
    expect(grund(t)).toBe('GROESSE');
    const krumm = akteurProfil({ ...ANGABEN, maxBytes: 1000 });
    const f = fehlerVon(() => signiere(gross, krumm));
    expect(f.message).toBe('Akteursbestätigung: größer als 1000 Bytes');
  });

  it('liest die Schlüsselliste mit den Arten des Profils', () => {
    const spki = schluessel.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const lies = (arten: string) => parseSchluesselListe(PROBE, `probe:kk-a:${arten}=${spki}`);
    expect(lies('ZWEI').get('kk-a')!.arten).toEqual(['ZWEI']);
    const unbekannt = fehlerVon(() => lies('KANZLEI'));
    expect(unbekannt.message).toMatch(/unbekannte Akteursarten/);
    const gemischt = fehlerVon(() => lies('EINS+ZWEI'));
    expect(gemischt.message).toMatch(/ZWEI darf nur allein stehen/);
    const opts = { ...OPTS, schluessel: lies('ZWEI') };
    expect(pruefeMitProfil(PROBE, signiere(claims({ knd: 'ZWEI' })), opts).ok).toBe(true);
    expect(pruefeMitProfil(PROBE, signiere(), opts)).toMatchObject({
      grund: 'SCHLUESSEL_AKTEURSART',
    });
  });

  it('gilt maxVorlaufS des Profils', () => {
    expect(pruefe(signiere(claims({ iat: JETZT_S + 5, exp: JETZT_S + 60 }))).ok).toBe(true);
    expect(grund(signiere(claims({ iat: JETZT_S + 6, exp: JETZT_S + 60 })))).toBe('IAT_ZUKUNFT');
  });
});

describe('fehler-basis mit eigenen Grundlisten', () => {
  const GRUENDE: FehlerGruende<'EIGEN_A' | 'EIGEN_B', 'LAGE_X'> = {
    verweigerungen: ['EIGEN_A', 'EIGEN_B'],
    konflikte: ['LAGE_X'],
  };
  const Schema = fehlerSchemaMit(GRUENDE);

  class ProbeFehler extends DienstFehlerBasis<'EIGEN_A' | 'EIGEN_B', 'LAGE_X'> {
    constructor(code: FehlerCode, grund?: 'EIGEN_A' | 'EIGEN_B', konflikt?: 'LAGE_X') {
      super(GRUENDE, code, 'Meldung', undefined, grund, konflikt);
    }
  }

  it('nimmt nur Gründe der eigenen Listen an', () => {
    expect(Schema.safeParse({ code: 'NICHT_BERECHTIGT', grund: 'EIGEN_B' }).success).toBe(true);
    expect(Schema.safeParse({ code: 'KONFLIKT', konflikt: 'LAGE_X' }).success).toBe(true);
    expect(Schema.safeParse({ code: 'NICHT_BERECHTIGT', grund: 'BEARBEITEN' }).success).toBe(false);
    expect(Schema.safeParse({ code: 'KONFLIKT', konflikt: 'BEREITS_ERLEDIGT' }).success).toBe(
      false,
    );
  });

  it('hält die Kopplung grund ⇔ 403 und konflikt ⇒ 409', () => {
    expect(Schema.safeParse({ code: 'NICHT_BERECHTIGT' }).success).toBe(false);
    expect(Schema.safeParse({ code: 'NICHT_GEFUNDEN', grund: 'EIGEN_A' }).success).toBe(false);
    expect(Schema.safeParse({ code: 'UNGUELTIG', konflikt: 'LAGE_X' }).success).toBe(false);
    expect(Schema.safeParse({ code: 'KONFLIKT' }).success).toBe(true);
    expect(Schema.safeParse({ code: 'INTERN', extra: 1 }).success).toBe(false);
  });

  it('Dienstfehler: eigene Gründe, Laufzeitprüfung und Status', () => {
    const f = new ProbeFehler('NICHT_BERECHTIGT', 'EIGEN_A');
    expect([f.name, f.status, f.grund, f.message]).toEqual([
      'DienstFehler',
      403,
      'EIGEN_A',
      'Meldung',
    ]);
    expect(new ProbeFehler('KONFLIKT', undefined, 'LAGE_X').status).toBe(409);
    expect(() => new ProbeFehler('NICHT_BERECHTIGT')).toThrow(TypeError);
    expect(() => new ProbeFehler('NICHT_GEFUNDEN', 'EIGEN_A')).toThrow(TypeError);
    expect(() => new ProbeFehler('NICHT_BERECHTIGT', 'BEARBEITEN' as unknown as 'EIGEN_A')).toThrow(
      TypeError,
    );
    expect(() => new ProbeFehler('INTERN', undefined, 'LAGE_X')).toThrow(TypeError);
    expect(
      () => new ProbeFehler('KONFLIKT', undefined, 'BEREITS_ERLEDIGT' as unknown as 'LAGE_X'),
    ).toThrow(TypeError);
  });

  it('der Dienstfehler des Tax-CMS ist ein DienstFehlerBasis', () => {
    const f = nichtBerechtigt('BEARBEITEN', 'x');
    expect(f).toBeInstanceOf(DienstFehler);
    expect(f).toBeInstanceOf(DienstFehlerBasis);
    expect(f.name).toBe('DienstFehler');
  });

  it('umschlagSchema: Erfolg mit Daten oder Fehler, sonst nichts', () => {
    const s = umschlagSchema(Schema, z.object({ n: z.number() }).strict());
    expect(s.safeParse({ ok: true, daten: { n: 1 } }).success).toBe(true);
    expect(s.safeParse({ ok: false, fehler: { code: 'INTERN' } }).success).toBe(true);
    expect(s.safeParse({ ok: true, daten: { n: 1 }, fehler: { code: 'INTERN' } }).success).toBe(
      false,
    );
    expect(s.safeParse({ ok: false, fehler: { code: 'NICHT_BERECHTIGT' } }).success).toBe(false);
    expect(s.safeParse({ ok: true, daten: { n: '1' } }).success).toBe(false);
  });
});
