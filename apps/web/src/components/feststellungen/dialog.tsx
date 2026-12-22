'use client';

import { useState, type ReactNode } from 'react';
import { DialogFormular } from '../ui/dialog';
import type { Aktion } from '../ui/formular';
import { BEGRUENDUNG_MAX } from '../ui/text';

/**
 * Gesperrte Buttons in `FormDialog` setzen `pointerEvents: 'none'` und zeigen
 * selbst keinen Tooltip; der Sperrgrund hängt deshalb an einem umschließenden
 * Element.
 */
export function Gesperrt({
  grund,
  blass = false,
  children,
}: {
  grund: string | null | undefined;
  blass?: boolean;
  children: ReactNode;
}) {
  if (!grund) return <>{children}</>;
  return (
    <span
      title={grund}
      style={{ display: 'inline-flex', cursor: 'not-allowed', ...(blass ? { opacity: 0.5 } : {}) }}
    >
      {children}
    </span>
  );
}

/**
 * Modal mit Formular für Server Actions (`DialogFormular`). Der Auslöser darf
 * auch innerhalb eines anderen Formulars stehen. Optional mit
 * Begründungspflicht wie BegruendungsDialog.
 */
export function FormDialog({
  ausloeser,
  ausloeserClass = 'btn-secondary btn-tiny',
  ausloeserTitel,
  titel,
  hinweis,
  action,
  felder,
  bestaetigen = 'Speichern',
  gefahr = false,
  disabled,
  disabledGrund,
  begruendungMin,
  begruendungMax = BEGRUENDUNG_MAX,
  begruendungHinweis = 'Wird mit Name und Zeitpunkt protokolliert.',
  breit = false,
  children,
}: {
  ausloeser: ReactNode;
  ausloeserClass?: string;
  ausloeserTitel?: string;
  titel: string;
  hinweis?: string;
  action: Aktion;
  felder?: Record<string, string>;
  bestaetigen?: string;
  gefahr?: boolean;
  disabled?: boolean;
  disabledGrund?: string;
  begruendungMin?: number;
  /** Obergrenze der Begründung laut Vertrag des Endpunkts. */
  begruendungMax?: number;
  begruendungHinweis?: string;
  breit?: boolean;
  children?: ReactNode;
}) {
  const [offen, setOffen] = useState(false);
  return (
    <>
      <Gesperrt grund={disabled ? (disabledGrund ?? 'gesperrt') : null}>
        <button
          type="button"
          className={ausloeserClass}
          onClick={() => setOffen(true)}
          disabled={disabled}
          title={disabled ? disabledGrund : ausloeserTitel}
          aria-haspopup="dialog"
          style={disabled ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
        >
          {ausloeser}
        </button>
      </Gesperrt>
      {offen ? (
        <DialogFormular
          titel={titel}
          hinweis={hinweis}
          breite={breit ? 720 : undefined}
          action={action}
          felder={felder}
          bestaetigen={bestaetigen}
          bestaetigenClass={gefahr ? 'btn-danger-outline' : 'btn-primary'}
          begruendung={
            begruendungMin != null
              ? { min: begruendungMin, max: begruendungMax, hinweis: begruendungHinweis }
              : undefined
          }
          onSchliessen={() => setOffen(false)}
        >
          {children}
        </DialogFormular>
      ) : null}
    </>
  );
}
