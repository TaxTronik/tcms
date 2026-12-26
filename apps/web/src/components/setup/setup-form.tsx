'use client';

import type { ReactNode } from 'react';
import { Icon } from '../icon';
import { SubmitButton, useAktionsFormular, type Aktion } from '../ui/formular';

/** Fehlermeldungen zeilenweise (Server liefert sie mit Zeilenumbruch getrennt). */
export function FehlerListe({ text }: { text: string }) {
  const [kopf, ...zeilen] = text.split('\n').filter(Boolean);
  return (
    <div className="alert-error mt-3 text-sm" role="alert">
      <strong>{kopf}</strong>
      {zeilen.length ? (
        <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {zeilen.map((z) => (
            <li key={z}>{z}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Formular eines Assistentenschritts: serialisiert den Schrittzustand als JSON
 * und bietet „Zurück", „Entwurf speichern" und „Weiter" bzw. „Version 1 anlegen".
 */
export function SetupForm({
  aktion,
  mandantId,
  gesehen,
  schritt,
  daten,
  darf,
  gesperrtGrund,
  hinweis,
  children,
}: {
  aktion: Aktion;
  mandantId: string;
  /** Stand des Entwurfs, den die Seite zeigt (TS-05: Abgleich im Dienst). */
  gesehen: number;
  schritt: number;
  daten: unknown;
  darf: boolean;
  gesperrtGrund?: string;
  hinweis?: ReactNode;
  children: ReactNode;
}) {
  const { state, formular } = useAktionsFormular(aktion);
  const letzter = schritt === 5;
  const sperre = darf ? undefined : gesperrtGrund;
  return (
    <form {...formular}>
      {/* Enter in einem Feld löst den ersten Absendeknopf aus: weiter, im letzten Schritt nur speichern. */}
      <SubmitButton
        name="ziel"
        value={letzter ? 'speichern' : 'weiter'}
        className="sr-only"
        disabled={!darf}
        title={sperre}
        unsichtbar
      >
        {letzter ? 'Entwurf speichern' : 'Weiter'}
      </SubmitButton>
      <input type="hidden" name="mandantId" value={mandantId} />
      <input type="hidden" name="schritt" value={schritt} />
      <input type="hidden" name="gesehen" value={gesehen} />
      <input type="hidden" name="daten" value={JSON.stringify(daten)} />
      <fieldset
        disabled={!darf}
        title={sperre}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
      >
        {children}
      </fieldset>
      <div style={{ padding: '0 18px' }}>
        {state?.fehler ? <FehlerListe text={state.fehler} /> : null}
        {state?.ok ? (
          <div className="alert-success mt-3 text-sm" role="status">
            {state.ok}
          </div>
        ) : null}
      </div>
      <div
        className="form-actions"
        style={{
          borderTop: '1px solid rgb(var(--border-subtle))',
          padding: '12px 18px',
          marginTop: 16,
        }}
      >
        <span className="text-xs text-muted" style={{ marginRight: 'auto' }}>
          {hinweis}
        </span>
        <SubmitButton
          name="ziel"
          value="zurueck"
          className="btn-secondary"
          disabled={!darf || schritt === 1}
          title={
            sperre ??
            (schritt === 1
              ? 'Erster Schritt'
              : 'Speichert den Entwurf und geht einen Schritt zurück')
          }
        >
          <Icon name="ArrowLeft" className="tx-icon-xs" /> Zurück
        </SubmitButton>
        <SubmitButton
          name="ziel"
          value="speichern"
          className="btn-secondary"
          disabled={!darf}
          title={sperre}
        >
          <Icon name="Save" className="tx-icon-xs" /> Entwurf speichern
        </SubmitButton>
        {letzter ? (
          <SubmitButton
            name="ziel"
            value="anlegen"
            className="btn-primary"
            disabled={!darf}
            title={sperre}
          >
            <Icon name="CheckCheck" className="tx-icon-xs" /> Tax-CMS Version 1 anlegen
          </SubmitButton>
        ) : (
          <SubmitButton
            name="ziel"
            value="weiter"
            className="btn-primary"
            disabled={!darf}
            title={sperre}
          >
            Weiter <Icon name="ChevronRight" className="tx-icon-xs" />
          </SubmitButton>
        )}
      </div>
    </form>
  );
}
