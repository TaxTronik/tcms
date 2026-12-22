'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { grenzenText, textLage, zaehlerText } from './text';

/**
 * Mehrzeiliges Textfeld mit Zähler. Ein zu langer Text bleibt vollständig
 * stehen, wird am Zähler gemeldet und lässt sich nicht absenden; ein
 * `maxLength` am Feld kürzte eingefügten Text ohne Hinweis (Befund 58). Sperrt
 * der Aufrufer den Absendeknopf, dann mit derselben Regel (`textLage`).
 */
export function ZaehlerFeld({
  id,
  name,
  form,
  label,
  labelClass = 'label',
  wert,
  onChange,
  min,
  max,
  hinweis,
  fussClass = 'row-between text-xs text-muted mt-1',
  required = true,
  kurzSperrt = false,
  rows,
  placeholder,
  style,
  'aria-label': ariaLabel,
}: {
  id?: string;
  name?: string;
  /** Formular, zu dem das Feld gehört, wenn es außerhalb steht. */
  form?: string;
  label?: ReactNode;
  labelClass?: string;
  wert: string;
  onChange: (text: string) => void;
  min: number;
  max: number;
  /** Text links neben dem Zähler. */
  hinweis?: ReactNode;
  fussClass?: string;
  required?: boolean;
  /** Auch ein zu kurzer Text lässt sich nicht absenden (Entwürfe dürfen kurz sein). */
  kurzSperrt?: boolean;
  rows?: number;
  placeholder?: string;
  style?: CSSProperties;
  'aria-label'?: string;
}) {
  const eigene = useId();
  const feldId = id ?? eigene;
  const feld = useRef<HTMLTextAreaElement>(null);
  const lage = textLage(wert, min, max);
  const zaehler = zaehlerText(lage, min, max);
  const fehler = lage.zuLang || (kurzSperrt && lage.zuKurz && wert) ? zaehler : '';
  useEffect(() => feld.current?.setCustomValidity(fehler), [fehler]);
  return (
    <div>
      {label ? (
        <label className={labelClass} htmlFor={feldId}>
          {label} <span className="text-muted text-xs">{grenzenText(min, max)}</span>
        </label>
      ) : null}
      <textarea
        ref={feld}
        id={feldId}
        name={name}
        form={form}
        className="input"
        rows={rows}
        placeholder={placeholder}
        style={style}
        value={wert}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        aria-label={ariaLabel}
        aria-invalid={lage.zuLang || undefined}
        aria-describedby={`${feldId}-zaehler`}
      />
      <div className={fussClass}>
        <span>{hinweis}</span>
        <span
          id={`${feldId}-zaehler`}
          className="mono shrink0"
          style={lage.zuLang ? { color: 'var(--ton-rot)' } : undefined}
        >
          {zaehler}
        </span>
      </div>
    </div>
  );
}

/**
 * `ZaehlerFeld` mit eigenem Zustand für Formulare, die den Text nicht selbst
 * brauchen. `vorgabe` gilt beim Öffnen: nur in Dialogen, die sich nach dem
 * Speichern schließen.
 */
export function Freitextfeld({
  vorgabe = '',
  ...feld
}: Omit<ComponentProps<typeof ZaehlerFeld>, 'wert' | 'onChange' | 'kurzSperrt'> & {
  vorgabe?: string;
}) {
  const [wert, setWert] = useState(vorgabe);
  return <ZaehlerFeld {...feld} wert={wert} onChange={setWert} kurzSperrt />;
}
