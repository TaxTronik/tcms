'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Moon, Sun } from 'lucide-react';
import { FRUEHESTER_TAG } from '@tcms/contract/basis';
import { DialogFormular } from './dialog';
import type { Aktion } from './formular';
import { stichtagZiel } from './stichtag';
import { BEGRUENDUNG_MAX } from './text';

// ----------------------------------------------------------------------------
// Darstellung hell/dunkel (localStorage, kein Flackern dank Bootstrap-Skript)
// ----------------------------------------------------------------------------

export function ThemeToggle() {
  const [dunkel, setDunkel] = useState(false);
  useEffect(() => setDunkel(document.documentElement.classList.contains('dark')), []);
  return (
    <button
      type="button"
      className="icon-action"
      title="Darstellung wechseln"
      aria-label="Darstellung wechseln"
      onClick={() => {
        const neu = !document.documentElement.classList.contains('dark');
        document.documentElement.classList.toggle('dark', neu);
        try {
          localStorage.setItem('tcms-theme', neu ? 'dark' : 'light');
        } catch {
          /* Speicher nicht verfügbar */
        }
        setDunkel(neu);
      }}
    >
      {dunkel ? <Sun className="tx-icon" aria-hidden /> : <Moon className="tx-icon" aria-hidden />}
    </button>
  );
}

// ----------------------------------------------------------------------------
// Stichtag-Selektor (Konzept 3.4.5): ?stand=YYYY-MM-DD, historisch = nur Lesen
// ----------------------------------------------------------------------------

export function StichtagSelector({ stand, heute }: { stand: string; heute: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = useId();
  // Die Eingabe bleibt hier, bis sie fertig ist: Beim Tippen meldet das Feld auch Zwischenstände.
  const [eingabe, setEingabe] = useState({ stand, wert: stand });
  if (eingabe.stand !== stand) setEingabe({ stand, wert: stand });
  const getippt = useRef(false);
  const angefragt = useRef(stand);
  useEffect(() => {
    angefragt.current = stand;
  }, [stand]);
  const zeige = (wert: string) => {
    const ziel = stichtagZiel(wert, angefragt.current, heute);
    if (ziel === null) {
      // Das Feld zeigt immer den Stichtag der Seite, nie eine liegen gebliebene Eingabe.
      if (stichtagZiel(wert, '', heute) === null) setEingabe({ stand, wert: angefragt.current });
      return;
    }
    angefragt.current = ziel || heute;
    setEingabe({ stand, wert: ziel || heute });
    const p = new URLSearchParams(params.toString());
    if (ziel) p.set('stand', ziel);
    else p.delete('stand');
    const q = p.toString();
    router.push(q ? `${pathname}?${q}` : pathname);
  };
  return (
    <span
      className="row-s"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) zeige(eingabe.wert);
      }}
    >
      <label className="label-sm mb-0" htmlFor={id} style={{ marginBottom: 0 }}>
        Stichtag
      </label>
      <input
        id={id}
        type="date"
        className="input"
        style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
        value={eingabe.wert}
        min={FRUEHESTER_TAG}
        max={heute}
        title="Getippte Daten gelten mit der Eingabetaste oder beim Verlassen des Felds"
        onPointerDown={() => {
          getippt.current = false;
        }}
        onKeyDown={(e) => {
          getippt.current = true;
          if (e.key === 'Enter') zeige(eingabe.wert);
        }}
        onChange={(e) => {
          setEingabe({ stand, wert: e.target.value });
          // Auswahl im Kalender ist fertig, sobald sie ankommt.
          if (!getippt.current) zeige(e.target.value);
        }}
      />
      <button
        type="button"
        className="text-xs text-muted"
        style={{ background: 'none', border: 0 }}
        onClick={() => zeige(heute)}
        title="Zum aktuellen Stand"
      >
        Heute
      </button>
    </span>
  );
}

/** Hängt den aktuellen Stichtag an interne Links an. */
export function useStandHref(href: string): string {
  const params = useSearchParams();
  const stand = params.get('stand');
  if (!stand) return href;
  return href.includes('?') ? `${href}&stand=${stand}` : `${href}?stand=${stand}`;
}

// ----------------------------------------------------------------------------
// Formulare mit Server Actions
// ----------------------------------------------------------------------------

export { AktionsForm, GeladenerStand, SubmitButton } from './formular';

// ----------------------------------------------------------------------------
// Modal mit Begründungspflicht (Konzept 6.4 OverrideModal)
// ----------------------------------------------------------------------------

export function BegruendungsDialog({
  ausloeser,
  ausloeserClass = 'btn-secondary btn-tiny',
  titel,
  hinweis,
  action,
  felder,
  bestaetigen = 'Absenden',
  min = 30,
  max = BEGRUENDUNG_MAX,
  vierAugen = true,
  disabled,
  disabledGrund,
  children,
}: {
  ausloeser: ReactNode;
  ausloeserClass?: string;
  titel: string;
  hinweis?: string;
  action: Aktion;
  felder?: Record<string, string>;
  bestaetigen?: string;
  min?: number;
  /** Obergrenze der Begründung laut Vertrag des Endpunkts. */
  max?: number;
  vierAugen?: boolean;
  disabled?: boolean;
  disabledGrund?: string;
  children?: ReactNode;
}) {
  const [offen, setOffen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={ausloeserClass}
        onClick={() => setOffen(true)}
        disabled={disabled}
        title={disabled ? disabledGrund : undefined}
        aria-haspopup="dialog"
      >
        {ausloeser}
      </button>
      {offen ? (
        <DialogFormular
          titel={titel}
          hinweis={hinweis}
          action={action}
          felder={felder}
          bestaetigen={bestaetigen}
          begruendung={{
            min,
            max,
            hinweis: vierAugen
              ? 'Wird von einer zweiten Person bestätigt.'
              : 'Wird mit Name und Zeitpunkt protokolliert.',
          }}
          onSchliessen={() => setOffen(false)}
        >
          {children}
        </DialogFormular>
      ) : null}
    </>
  );
}

export { DetailDrawer } from './dialog';

// ----------------------------------------------------------------------------
// Umschaltgruppe, deren Zustand im Query-Parameter liegt
// ----------------------------------------------------------------------------

export function ToggleGroupLink({
  param,
  optionen,
  aktiv,
  label,
}: {
  param: string;
  optionen: [string, string][];
  aktiv: string;
  label: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <div className="toggle-group" role="tablist" aria-label={label}>
      {optionen.map(([wert, text]) => (
        <button
          key={wert}
          type="button"
          role="tab"
          aria-selected={aktiv === wert}
          className={aktiv === wert ? 'active' : undefined}
          onClick={() => {
            const p = new URLSearchParams(params.toString());
            p.set(param, wert);
            router.push(`${pathname}?${p.toString()}`, { scroll: false });
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
