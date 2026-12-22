'use client';

import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { leseBetrag, zeigeBetrag, type BetragRegel } from './betrag';

/**
 * Eingabe eines Euro-Betrags in deutscher Schreibweise. Ein Textfeld, weil
 * `type="number"` „12.000" als 12 liest (Befund 33). Mit `name` geht der
 * eingegebene Text an die Action, die ihn mit demselben Parser liest; mit
 * `onWert` erhält der Aufrufer die Zahl (`NaN`, solange die Eingabe nicht
 * annehmbar ist). Beim Verlassen erscheint der gelesene Betrag ausgeschrieben.
 */
export function Betragsfeld({
  id,
  name,
  wert,
  onWert,
  leerErlaubt = false,
  required,
  placeholder,
  breite,
  style,
  'aria-label': ariaLabel,
  ...regel
}: BetragRegel & {
  id?: string;
  name?: string;
  /** Anfangswert bzw. Wert des Aufrufers. */
  wert: number | null;
  onWert?: (n: number | null) => void;
  /** Leer bleibt leer (`null`); sonst zählt ein leeres Feld als 0 €. */
  leerErlaubt?: boolean;
  required?: boolean;
  placeholder?: string;
  /** Breite von Feld und Meldung; ohne Angabe volle Breite. */
  breite?: number;
  style?: CSSProperties;
  'aria-label'?: string;
}) {
  const feld = useRef<HTMLInputElement>(null);
  const fehlerId = useId();
  // `gemeldet`: zuletzt gemeldeter Wert; weicht `wert` davon ab, kam er von außen.
  const [stand, setStand] = useState({ gemeldet: wert, text: zeigeBetrag(wert) });
  if (!Object.is(stand.gemeldet, wert)) setStand({ gemeldet: wert, text: zeigeBetrag(wert) });

  const { fehler } = leseBetrag(stand.text, regel);
  useEffect(() => feld.current?.setCustomValidity(fehler ?? ''), [fehler]);

  return (
    <span style={{ display: 'block', width: breite }}>
      <input
        ref={feld}
        id={id}
        name={name}
        type="text"
        inputMode="decimal"
        className="input mono"
        style={style}
        required={required}
        placeholder={placeholder}
        value={stand.text}
        onChange={(e) => {
          const n = leseBetrag(e.target.value, regel).wert;
          const neu = n === null && !leerErlaubt ? 0 : n;
          setStand({ gemeldet: onWert ? neu : wert, text: e.target.value });
          onWert?.(neu);
        }}
        onBlur={() => {
          if (fehler) return;
          const n = leseBetrag(stand.text, regel).wert;
          // Ein geleertes Pflichtfeld bleibt leer und wird beim Absenden gemeldet.
          const text = n === null && !leerErlaubt && !required ? '0' : zeigeBetrag(n);
          setStand((s) => ({ ...s, text }));
        }}
        aria-label={ariaLabel}
        aria-invalid={fehler ? true : undefined}
        aria-describedby={fehler ? fehlerId : undefined}
      />
      {fehler ? (
        <span
          id={fehlerId}
          role="alert"
          className="text-11"
          style={{ display: 'block', color: 'var(--ton-rot)', whiteSpace: 'normal' }}
        >
          {fehler}
        </span>
      ) : null}
    </span>
  );
}
