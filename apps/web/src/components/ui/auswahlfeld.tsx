/**
 * Beschriftetes Auswahlfeld eines Dialogs. Ohne `vorgabe` ist die Auswahl
 * Pflicht: Das Feld beginnt mit „bitte wählen", das sich nicht absenden lässt.
 */
export function Auswahlfeld({
  id,
  name,
  label,
  optionen,
  vorgabe,
}: {
  id: string;
  name: string;
  label: string;
  optionen: readonly (readonly [wert: string, text: string])[];
  vorgabe?: string;
}) {
  return (
    <>
      <label className="label-sm" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        name={name}
        className="input"
        style={{ width: '100%' }}
        defaultValue={vorgabe ?? ''}
        required={vorgabe === undefined}
      >
        {vorgabe === undefined ? (
          <option value="" disabled>
            bitte wählen
          </option>
        ) : null}
        {optionen.map(([wert, text]) => (
          <option key={wert} value={wert}>
            {text}
          </option>
        ))}
      </select>
    </>
  );
}
