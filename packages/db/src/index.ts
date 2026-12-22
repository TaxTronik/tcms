// =============================================================================
// Datenzugriff des Tax-CMS (Prisma 7 mit Treiberadapter pg).
//
// Zwei Verbindungen (ADR 0001 §4):
//   - Laufzeit: `DATABASE_URL` als `tcms_app` (NOBYPASSRLS, nur DML). Zugriff
//     ausschließlich über `mitTenant`; einen ungebundenen Client exportiert
//     dieses Paket bewusst nicht.
//   - Migration und Seed: `DATABASE_OWNER_URL` als `tcms_owner` (bzw. ein
//     Superuser in der Entwicklung), über `erzeugeClient`.
// =============================================================================

// Explizit statt `export *`: @prisma/client ist CommonJS (Turbopack-Warnung).
export { Prisma, PrismaClient } from '@prisma/client';
export type * from '@prisma/client';

export {
  aktuellerTenant,
  ANWEISUNG_MAX_MS,
  erzeugeClient,
  KONTEXT_VERAENDERT,
  LaufzeitpoolFehler,
  mitTenant,
  pruefeLaufzeitpool,
  pruefeLaufzeitRolle,
  pruefeLaufzeitverbindung,
  pruefeTenantId,
  SPERR_WARTEZEIT_MS,
  sperrSchluessel,
  TENANT_EINSTELLUNG,
  TRANSAKTION_MS,
  TenantFehler,
  tenantSperre,
  VERBINDUNG_WARTEZEIT_MS,
  ZeitlimitFehler,
  type TenantOptionen,
  type Tx,
} from './tenant';
export { AUDIT_SPERRE, schreibeAudit, schreibeAuditFolge, type AuditInput } from './audit';
export {
  EINGABE_FEHLERCODES,
  EINGABE_MELDUNG,
  eingabeFehlercode,
  KONFLIKT_FEHLERCODES,
  konfliktFehlercode,
  ZEITLIMIT_FEHLERCODES,
  ZEITLIMIT_MELDUNG,
  zeitlimitFehlercode,
  type EingabeFehlercode,
  type KonfliktFehlercode,
  type ZeitlimitFehlercode,
} from './fehler';
