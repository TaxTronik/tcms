import type { ReactNode } from 'react';
import { fmtDatum, fmtDatumZeit } from '@tcms/domain';
import { auditBezeichnung } from '@/components/audit/bezeichnungen';
import type { AuditZeile } from '@/server/risiken-kontrollen-aufruf';
import { BegruendungsDialog } from './client';
import type { Aktion } from './formular';

// =============================================================================
// Bausteine der Detail-Drawer (Risiko, Kontrolle): Kopf, aufklappbarer
// Abschnitt, Zeilen der Audit-Spur und das Ablehnen eines Antrags.
// =============================================================================

/** Kompaktes Auswahlfeld in Drawer-Dialogen. */
export const SELECT_KOMPAKT = { padding: '5px 10px', fontSize: 13 } as const;

/** Datum mit Uhrzeit; reine Tagesdaten (UTC-Mitternacht) ohne Uhrzeit. */
export function datumZeit(d: Date): string {
  return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 ? fmtDatum(d) : fmtDatumZeit(d);
}

/** Kopf eines Drawers: Code und Titel, Badges (`children`) und die Merkmalszeile. */
export function DrawerKopf({
  code,
  titel,
  merkmale,
  children,
}: {
  code: string;
  titel: string;
  merkmale: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span className="text-base font-b text-primary">
          {code} · {titel}
        </span>
        {children}
      </div>
      <div className="text-xs text-muted mt-1">{merkmale}</div>
    </>
  );
}

export function Abschnitt({
  titel,
  offen,
  children,
  rechts,
}: {
  titel: ReactNode;
  offen?: boolean;
  children: ReactNode;
  rechts?: ReactNode;
}) {
  return (
    <details className="details-box" open={offen}>
      <summary>
        <span className="grow">{titel}</span>
        {rechts}
      </summary>
      <div className="details-body col">{children}</div>
    </details>
  );
}

/** Audit-Spur eines Objekts; `kurztext` fasst das Detail des Eintrags zusammen (leer: ohne Zusatz). */
export function AuditSpur({
  zeilen,
  kurztext,
}: {
  zeilen: readonly AuditZeile[];
  kurztext: (detail: Record<string, unknown>) => string | null;
}) {
  return zeilen.map((a) => {
    const zusatz = kurztext(a.detail);
    return (
      <div key={a.pos} className="row" style={{ alignItems: 'flex-start' }}>
        <span className="text-xs mono text-muted shrink0">{datumZeit(a.at)}</span>
        <span className="text-xs text-secondary shrink0">{a.actorName}</span>
        <span className="text-sm grow">
          {auditBezeichnung(a.aktion)}
          {zusatz ? <span className="text-11 text-muted"> · {zusatz}</span> : null}
        </span>
      </div>
    );
  });
}

/**
 * Antrag ablehnen (zweite Person) bzw. zurückziehen: Die beantragende Person
 * nimmt ihren Antrag auf demselben Weg zurück, der Service unterscheidet beides.
 */
export function AntragAblehnen({
  zweitePerson,
  titel,
  action,
  felder,
  sperre,
}: {
  zweitePerson: boolean;
  /** Titel des Dialogs beim Ablehnen durch die zweite Person. */
  titel: string;
  action: Aktion;
  felder: Record<string, string>;
  sperre: string | null;
}) {
  return (
    <BegruendungsDialog
      ausloeser={zweitePerson ? 'Ablehnen…' : 'Zurückziehen…'}
      titel={zweitePerson ? titel : 'Antrag zurückziehen'}
      action={action}
      felder={felder}
      bestaetigen={zweitePerson ? 'Ablehnen' : 'Zurückziehen'}
      vierAugen={false}
      disabled={!!sperre}
      disabledGrund={sperre ?? undefined}
    />
  );
}
