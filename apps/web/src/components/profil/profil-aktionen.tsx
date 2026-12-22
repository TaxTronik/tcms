'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { Geschaeftsprofil } from '@tcms/domain';
import { Icon } from '../icon';
import { SubmitButton, useAktionsFormular, type Aktion } from '../ui/formular';
import { ProfilFormular, type PersonInfo } from './profil-formular';

/** „Profil ändern": neuer Profilstand mit Gültig-ab-Datum; Trigger laut Fachkonzept § 4/§ 7. */
export function ProfilAenderung({
  aktion,
  mandantId,
  profilStandId,
  start,
  personen,
  heuteIso,
  abbrechen,
}: {
  aktion: Aktion;
  mandantId: string;
  /** Offener Stand, auf dem die Änderung beruht (TS-05: sonst Konflikt). */
  profilStandId: string;
  start: Geschaeftsprofil;
  personen: PersonInfo[];
  heuteIso: string;
  abbrechen: string;
}) {
  const [profil, setProfil] = useState(start);
  // Merkmal des Stands, aus dem die Felder stammen: Es folgt keinem später geladenen (TS-05).
  const [gesehen] = useState(profilStandId);
  const { state, formular } = useAktionsFormular(aktion);
  return (
    <form {...formular}>
      <input type="hidden" name="mandantId" value={mandantId} />
      <input type="hidden" name="profilStandId" value={gesehen} />
      <input type="hidden" name="profil" value={JSON.stringify(profil)} />
      <div className="p-4">
        <ProfilFormular
          wert={profil}
          onChange={setProfil}
          personen={personen}
          heuteIso={heuteIso}
        />
        <div className="row-lg mt-4" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <label className="label-sm" htmlFor="gueltig-ab">
              Gültig ab
            </label>
            <input
              id="gueltig-ab"
              name="gueltigAb"
              type="date"
              className="input"
              style={{ width: 'auto' }}
              min={heuteIso}
              defaultValue={heuteIso}
              required
            />
          </div>
          <label className="row-s" style={{ paddingBottom: 8 }}>
            <input type="checkbox" className="checkbox" name="ereignisse" defaultChecked />
            <span className="text-sm">Ereignisse im Ereigniseingang anlegen</span>
          </label>
        </div>
        <p className="hint">
          Der bisherige Stand wird zum Gültig-ab-Datum geschlossen, ein neuer Stand angelegt;
          frühere Stände bleiben unverändert. Je geänderter Profilfrage entsteht das Ereignis laut
          Fachkonzept (z. B. P2 → T-02). Risiken, deren Grundlage sich ändert, werden zur
          Neubewertung markiert. Abwählen, wenn die Änderung aus einem bereits erfassten Ereignis
          stammt.
        </p>
        {state?.fehler ? (
          <div className="alert-error mt-3 text-sm" role="alert">
            {state.fehler}
          </div>
        ) : null}
      </div>
      <div
        className="form-actions"
        style={{ borderTop: '1px solid rgb(var(--border-default))', padding: '12px 16px' }}
      >
        <Link href={abbrechen} className="btn-secondary">
          Abbrechen
        </Link>
        <SubmitButton>
          <Icon name="Save" className="tx-icon-xs" /> Neuen Profilstand anlegen
        </SubmitButton>
      </div>
    </form>
  );
}

/** „Risiko aufnehmen" für einen deterministischen Profilvorschlag (ein Klick, protokolliert). */
export function RisikoAufnehmen({
  aktion,
  mandantId,
  code,
  darf,
  grund,
  label = 'Risiko aufnehmen',
}: {
  aktion: Aktion;
  mandantId: string;
  code: string;
  darf: boolean;
  grund?: string;
  label?: string;
}) {
  const { state, formular } = useAktionsFormular(aktion);
  return (
    <form {...formular} className="col-s" style={{ alignItems: 'flex-end' }}>
      <input type="hidden" name="mandantId" value={mandantId} />
      <input type="hidden" name="code" value={code} />
      {state?.ok ? (
        <span className="badge-green">
          <Icon name="Check" className="tx-icon-xs" /> aufgenommen
        </span>
      ) : (
        <SubmitButton
          className="btn-secondary btn-tiny"
          disabled={!darf}
          title={darf ? `${code} mit Katalogkontrollen ins Inventar aufnehmen` : grund}
        >
          <Icon name="Plus" className="tx-icon-xs" /> {label}
        </SubmitButton>
      )}
      {state?.fehler ? (
        <span
          className="text-11"
          style={{ color: 'var(--ton-rot)', maxWidth: 320, textAlign: 'right' }}
          role="alert"
        >
          {state.fehler}
        </span>
      ) : null}
      {state?.ok ? (
        <span
          className="text-11 text-muted"
          style={{ maxWidth: 420, textAlign: 'right' }}
          role="status"
        >
          {state.ok}
        </span>
      ) : null}
    </form>
  );
}
