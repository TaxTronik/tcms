// =============================================================================
// Mandantenkontext des Tax-CMS (ADR 0001 §4): bindet die gemeinsame
// Implementierung `kontext.ts` an die Werte von tcms. Jeder Datenbankzugriff
// der Laufzeit läuft in genau einer Transaktion, in der `tcms.tenant_id`
// transaktionslokal gesetzt ist; RLS filtert damit jede Tabelle auf diesen
// Tenant. Ohne Kontext sieht die Laufzeitrolle nichts.
//
// fibu übernimmt `kontext.ts` als vendorte Kopie und bindet sie dort an seine
// eigenen Werte (Einstellungen, Rolle, Akteur). Die Schutzregeln (fail closed,
// RT-02, Zeitlimits, Restrisiko ADR 0001 §10) stehen in `kontext.ts`.
// =============================================================================

import { erzeugeKontext, type TenantOptionen as KontextOptionen, type Tx } from './kontext';

export {
  ANWEISUNG_MAX_MS,
  KONTEXT_VERAENDERT,
  LaufzeitpoolFehler,
  pruefeTenantId,
  SPERR_WARTEZEIT_MS,
  TenantFehler,
  TRANSAKTION_MS,
  VERBINDUNG_WARTEZEIT_MS,
  ZeitlimitFehler,
  type Tx,
} from './kontext';

/** Name der transaktionslokalen Einstellung, die RLS auswertet. */
export const TENANT_EINSTELLUNG = 'tcms.tenant_id';

/** Optionen von `mitTenant`; tcms kennt keinen Akteur in der Datenbank. */
export type TenantOptionen = Omit<KontextOptionen, 'akteur'>;

const kontext = erzeugeKontext({
  praefix: 'tcms',
  tenantEinstellung: TENANT_EINSTELLUNG,
  laufzeitRolle: 'tcms_app',
  hinweisUrl: 'Siehe .env.example.',
  // Wie RLS: `tcms_aktueller_tenant()` ist NULL bei fehlendem oder ungültigem Wert.
  liesTenant: async (tx) => {
    const [zeile] = await tx.$queryRaw<{ tenant: string | null }[]>`
      SELECT tcms_aktueller_tenant()::text AS tenant`;
    return zeile?.tenant;
  },
});

export const {
  aktuellerTenant,
  erzeugeClient,
  pruefeLaufzeitRolle,
  pruefeLaufzeitverbindung,
  pruefeLaufzeitpool,
} = kontext;

/**
 * Führt `fn` in einer Transaktion im Kontext des Tenants aus (`kontext.ts`).
 * Lesen wie Schreiben einer Anfrage laufen vollständig in genau einer solchen
 * Transaktion (ADR 0001 §4).
 */
export function mitTenant<T>(
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: TenantOptionen = {},
): Promise<T> {
  return kontext.mitTenant(tenantId, fn, opts);
}

/**
 * 64-Bit-Schlüssel für Advisory-Locks je Tenant und Bereich (ADR 0001 §4,
 * TS-08): verschiedene Tenants sperren sich nicht gegenseitig.
 */
export function sperrSchluessel(bereich: string, tenantId: string): bigint {
  return kontext.sperrSchluessel(bereich, tenantId);
}

/**
 * Transaktionsgebundene Sperre je Tenant und Bereich (z. B. `audit`,
 * Nummernkreise). Der Tenant kommt aus dem Kontext, nicht vom Aufrufer.
 */
export function tenantSperre(tx: Tx, bereich: string): Promise<string> {
  return kontext.tenantSperre(tx, bereich);
}
