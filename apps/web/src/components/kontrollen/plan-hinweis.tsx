import Link from 'next/link';
import { fmtDatum } from '@tcms/domain';
import type { KontrolleView } from '@/server/kontext';
import type { StaffSeite } from '@/server/seite';

// Lücken im Plan (Kontrollmatrix, Kontrolldetail, Kalender): Der Turnus ist
// verstrichen, weil nach der letzten Periode nichts mehr geplant ist, es gab nie
// eine planmäßige Durchführung, oder der damalige Plan ist im Rückblick nicht
// vollständig dokumentiert.

export const PLAN_UNVOLLSTAENDIG =
  'Der Plan wurde nach dem Stichtag geändert; die damals geplanten Perioden sind nicht vollständig dokumentiert.';

type Ziel = Pick<StaffSeite, 'basis' | 'mitStand'>;

/**
 * Kontrollen mit Turnus ohne jede planmäßige Durchführung, obwohl der
 * Wirksamkeitszeitraum feststeht (etwa nach seinem Ende aufgenommen). Der
 * Betriebsstand bleibt „keine Durchführung“, bis die Fortsetzung eine plant.
 */
export function ohnePlan({
  programm,
  kontrollen,
  durchfuehrungen,
}: Pick<StaffSeite['ctx'], 'programm' | 'kontrollen' | 'durchfuehrungen'>): KontrolleView[] {
  if (!programm?.wirksamAb) return [];
  const geplant = new Set(
    durchfuehrungen.filter((d) => !d.ausserplanmaessig).map((d) => d.kontrolleId),
  );
  return kontrollen.filter(
    (k) => k.frequenz.turnus !== 'KEIN' && !k.planUnvollstaendig && !geplant.has(k.id),
  );
}

/** Weg zur Fortsetzung: Karte „Wirksamkeitszeitraum" der Programmübersicht. */
export function ZurFortsetzung({ seite, className }: { seite: Ziel; className?: string }) {
  return (
    <Link href={seite.mitStand(`${seite.basis}#wirksamkeitszeitraum`)} className={className}>
      Wirksamkeitszeitraum fortsetzen →
    </Link>
  );
}

/** Zelle bzw. Zeile einer Kontrolle mit verstrichenem Turnus. */
export function TurnusVerstrichen({ seit }: { seit: Date }) {
  return (
    <span
      className="text-11"
      style={{ color: 'var(--ton-rot)' }}
      title="Fälligkeit der ersten Durchführung, die nach der letzten geplanten Periode anstünde"
    >
      Turnus verstrichen seit {fmtDatum(seit)}
    </span>
  );
}

/** Zusammenfassung über alle Kontrollen (über Liste und Matrix). */
export function PlanHinweise({ seite }: { seite: Ziel & Pick<StaffSeite, 'ctx'> }) {
  const { kontrollen } = seite.ctx;
  const nieGeplant = ohnePlan(seite.ctx);
  const verstrichen = kontrollen.filter((k) => k.turnusVerstrichenSeit);
  const unvollstaendig = kontrollen.filter((k) => k.planUnvollstaendig);
  const codes = (liste: readonly KontrolleView[]) => liste.map((k) => k.code).join(', ');
  return (
    <>
      {verstrichen.length ? (
        <div className="alert-warning mb-3 row-between" role="note" style={{ gap: 12 }}>
          <span className="text-sm">
            <strong>Turnus verstrichen ({verstrichen.length}):</strong> {codes(verstrichen)}. Nach
            der letzten Periode ist keine Durchführung geplant; frühere Ergebnisse zählen im Netto
            (Betrieb) nicht mehr.
          </span>
          <ZurFortsetzung seite={seite} className="text-sm shrink0" />
        </div>
      ) : null}
      {nieGeplant.length ? (
        <div className="alert-warning mb-3 row-between" role="note" style={{ gap: 12 }}>
          <span className="text-sm">
            <strong>Ohne planmäßige Durchführung ({nieGeplant.length}):</strong> {codes(nieGeplant)}
            . Im Wirksamkeitszeitraum ist keine Durchführung geplant; Zusatzkontrollen ohne Befund
            zählen im Netto (Betrieb) nicht.
          </span>
          <ZurFortsetzung seite={seite} className="text-sm shrink0" />
        </div>
      ) : null}
      {unvollstaendig.length ? (
        <div className="alert-info mb-3 text-sm" role="note">
          <strong>Plan unvollständig ({unvollstaendig.length}):</strong> {codes(unvollstaendig)}.{' '}
          {PLAN_UNVOLLSTAENDIG}
        </div>
      ) : null}
    </>
  );
}
