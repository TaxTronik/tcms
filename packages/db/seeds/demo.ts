// =============================================================================
// Statisches Demo-Verzeichnis (fiktiv). Ersetzt die frühere Tabelle `Person`:
// Personen, Mandanten und Zuständigkeiten gehören im Zielbild der kanzleikonsole
// (ADR 0001 §5). Seed und Demo-Oberfläche (`@tcms/db/demo`) teilen sich diese
// festen UUIDs; der Dienst (apps/api) importiert dieses Modul nie.
// =============================================================================

/** Fester Tenant (Kanzlei) der Demo. */
export const DEMO_TENANT_ID = '7a1e0000-0000-4000-8000-00000000d3e0';

export type DemoMandantRolle =
  | 'GESETZLICHER_VERTRETER'
  | 'TAX_COMPLIANCE_BEAUFTRAGTER'
  | 'MITARBEITER';

export interface DemoPerson {
  id: string;
  name: string;
  kuerzel: string;
  email: string;
  telefon: string | null;
  funktion: string;
  art: 'KANZLEI' | 'MANDANT';
  /** Kanzlei: Admin/Partner. */
  istAdmin: boolean;
  /** Kanzlei: Berufsträger:in. */
  istBerufstraeger: boolean;
  /** Mandantenkontakt: Mandant und Rolle (wird als MandantKontaktRolle geseedet). */
  mandantId: string | null;
  rolle: DemoMandantRolle | null;
}

export interface DemoMandant {
  id: string;
  name: string;
  rechtsform: string;
  datevNr: string;
  /** Zuständige:r Berufsträger:in (in der kanzleikonsole: `cli.bt`). */
  berufstraegerId: string;
  /** Hauptbearbeitung (in der kanzleikonsole: `cli.hb`). */
  bearbeitungId: string;
}

const pid = (n: number) => `b1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mid = (datev: string) => `a1000000-0000-4000-8000-${datev.padStart(12, '0')}`;

export const DEMO_IDS = {
  anna: pid(1),
  leon: pid(2),
  thomas: pid(3),
  jana: pid(11),
  murat: pid(12),
  sabine: pid(13),
  clara: pid(21),
  ole: pid(22),
  jonas: pid(31),
  pia: pid(41),
  henrik: pid(42),
  lea: pid(51),
  nils: pid(52),
  outdoor: mid('4711'),
  wohnen: mid('4720'),
  manufaktur: mid('4733'),
  elektronik: mid('4698'),
  roesterei: mid('4752'),
} as const;

const I = DEMO_IDS;

const kanzlei = (
  id: string,
  name: string,
  kuerzel: string,
  email: string,
  funktion: string,
  p: { admin?: boolean; bt?: boolean; telefon?: string },
): DemoPerson => ({
  id,
  name,
  kuerzel,
  email,
  telefon: p.telefon ?? null,
  funktion,
  art: 'KANZLEI',
  istAdmin: p.admin ?? false,
  istBerufstraeger: p.bt ?? false,
  mandantId: null,
  rolle: null,
});

const kontakt = (
  id: string,
  name: string,
  kuerzel: string,
  email: string,
  funktion: string,
  mandantId: string,
  rolle: DemoMandantRolle,
): DemoPerson => ({
  id,
  name,
  kuerzel,
  email,
  telefon: null,
  funktion,
  art: 'MANDANT',
  istAdmin: false,
  istBerufstraeger: false,
  mandantId,
  rolle,
});

export const DEMO_PERSONEN: readonly DemoPerson[] = Object.freeze([
  kanzlei(
    I.anna,
    'StB Dr. Anna Muster',
    'AM',
    'anna.muster@kanzlei-muster.example',
    'Berufsträgerin, Partnerin',
    {
      admin: true,
      bt: true,
      telefon: '+49 561 1234567',
    },
  ),
  kanzlei(
    I.leon,
    'Leon Mustermann',
    'LM',
    'leon.mustermann@kanzlei-muster.example',
    'Bearbeitung',
    {
      telefon: '+49 561 1234568',
    },
  ),
  kanzlei(
    I.thomas,
    'StB Thomas Probe',
    'TP',
    'thomas.probe@kanzlei-muster.example',
    'Berufsträger',
    {
      bt: true,
    },
  ),
  kontakt(
    I.jana,
    'Jana Beispiel',
    'JB',
    'jana.beispiel@beispiel-outdoor.example',
    'Geschäftsführerin',
    I.outdoor,
    'GESETZLICHER_VERTRETER',
  ),
  kontakt(
    I.murat,
    'Murat Beispiel',
    'MB',
    'murat.beispiel@beispiel-outdoor.example',
    'Leitung Finanzen',
    I.outdoor,
    'TAX_COMPLIANCE_BEAUFTRAGTER',
  ),
  kontakt(
    I.sabine,
    'Sabine Musterfrau',
    'SM',
    'sabine.musterfrau@beispiel-outdoor.example',
    'Buchhaltung',
    I.outdoor,
    'MITARBEITER',
  ),
  kontakt(
    I.clara,
    'Clara Muster',
    'CM',
    'clara.muster@beispiel-wohnen.example',
    'Geschäftsführerin',
    I.wohnen,
    'GESETZLICHER_VERTRETER',
  ),
  kontakt(
    I.ole,
    'Ole Mustermann',
    'OM',
    'ole.mustermann@beispiel-wohnen.example',
    'Kaufmännische Leitung',
    I.wohnen,
    'TAX_COMPLIANCE_BEAUFTRAGTER',
  ),
  kontakt(
    I.jonas,
    'Jonas Probe',
    'JP',
    'jonas.probe@beispiel-manufaktur.example',
    'Geschäftsführer',
    I.manufaktur,
    'GESETZLICHER_VERTRETER',
  ),
  kontakt(
    I.pia,
    'Pia Musterfrau',
    'PM',
    'pia.musterfrau@beispiel-elektronik.example',
    'Komplementärin',
    I.elektronik,
    'GESETZLICHER_VERTRETER',
  ),
  kontakt(
    I.henrik,
    'Henrik Beispiel',
    'HB',
    'henrik.beispiel@beispiel-elektronik.example',
    'Leitung Rechnungswesen',
    I.elektronik,
    'TAX_COMPLIANCE_BEAUFTRAGTER',
  ),
  kontakt(
    I.lea,
    'Lea Probe',
    'LP',
    'lea.probe@beispiel-roesterei.example',
    'Geschäftsführerin',
    I.roesterei,
    'GESETZLICHER_VERTRETER',
  ),
  kontakt(
    I.nils,
    'Nils Muster',
    'NM',
    'nils.muster@beispiel-roesterei.example',
    'Buchhaltung',
    I.roesterei,
    'TAX_COMPLIANCE_BEAUFTRAGTER',
  ),
]);

export const DEMO_MANDANTEN: readonly DemoMandant[] = Object.freeze([
  {
    id: I.outdoor,
    name: 'Beispiel Outdoor GmbH',
    rechtsform: 'KapG',
    datevNr: '4711',
    berufstraegerId: I.anna,
    bearbeitungId: I.leon,
  },
  {
    id: I.wohnen,
    name: 'Beispiel Wohnen GmbH',
    rechtsform: 'KapG',
    datevNr: '4720',
    berufstraegerId: I.thomas,
    bearbeitungId: I.leon,
  },
  {
    id: I.manufaktur,
    name: 'Beispiel Manufaktur UG (haftungsbeschränkt)',
    rechtsform: 'KapG',
    datevNr: '4733',
    berufstraegerId: I.anna,
    bearbeitungId: I.leon,
  },
  {
    id: I.elektronik,
    name: 'Beispiel Elektronik KG',
    rechtsform: 'PersG',
    datevNr: '4698',
    berufstraegerId: I.thomas,
    bearbeitungId: I.leon,
  },
  {
    id: I.roesterei,
    name: 'Beispiel Kaffeerösterei GmbH',
    rechtsform: 'KapG',
    datevNr: '4752',
    berufstraegerId: I.anna,
    bearbeitungId: I.leon,
  },
]);

export function demoPerson(id: string | null | undefined): DemoPerson | null {
  if (!id) return null;
  return DEMO_PERSONEN.find((p) => p.id === id.toLowerCase()) ?? null;
}

export function demoMandant(id: string | null | undefined): DemoMandant | null {
  if (!id) return null;
  return DEMO_MANDANTEN.find((m) => m.id === id.toLowerCase()) ?? null;
}
