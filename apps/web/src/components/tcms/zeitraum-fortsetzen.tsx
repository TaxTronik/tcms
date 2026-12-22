import { fmtDatum } from '@tcms/domain';
import { setzeZeitraumFort } from '@/server/actions/zeitraum';
import { KEIN_RECHT } from '@/server/aktion';
import { NUR_AKTUELL, type StaffSeite } from '@/server/seite';
import { FormDialog } from '../feststellungen/dialog';
import { Icon } from '../icon';
import { fortsetzung } from './zeitraum';

/**
 * Dialog „Zeitraum fortsetzen" (Programmübersicht). Das gesehene Ende geht als
 * verstecktes Feld `bisher` mit (TS-05); nach einer Fortsetzung beginnt der
 * Dialog mit dem neuen Ende von vorn (`key`).
 */
export function ZeitraumFortsetzen({ seite, wirksamBis }: { seite: StaffSeite; wirksamBis: Date }) {
  const { ctx } = seite;
  const f = fortsetzung(wirksamBis, ctx.heute);
  const sperre = ctx.historisch ? NUR_AKTUELL : seite.darfBearbeiten ? null : KEIN_RECHT;
  return (
    <FormDialog
      key={f.bisher}
      ausloeser={
        <>
          <Icon name="CalendarClock" className="tx-icon-xs" /> Zeitraum fortsetzen…
        </>
      }
      titel="Wirksamkeitszeitraum fortsetzen"
      hinweis={`Bisheriges Ende: ${fmtDatum(wirksamBis)}. Der Beginn bleibt unverändert.`}
      action={setzeZeitraumFort}
      felder={{ mandantId: ctx.mandant.id, bisher: f.bisher, stand: seite.standFeld }}
      bestaetigen="Fortsetzen"
      disabled={sperre !== null}
      disabledGrund={sperre ?? undefined}
    >
      <div>
        <label className="label-sm" htmlFor="zeitraum-ende">
          Neues Ende
        </label>
        <input
          id="zeitraum-ende"
          name="wirksamBis"
          type="date"
          className="input"
          style={{ width: 'auto' }}
          min={f.min}
          max={f.max}
          defaultValue={f.vorschlag}
          required
        />
        <p className="hint mt-1">
          Je Fortsetzung höchstens drei Jahre, also bis {fmtDatum(new Date(`${f.max}T00:00:00Z`))}.
        </p>
      </div>
      <p className="hint">
        Jede aktive Kontrolle wird ab dem Tag nach dem bisherigen Ende mit ihrer geltenden Frequenz
        geplant. Liegt das Ende schon zurück, entstehen auch die verstrichenen Perioden; sie werden
        ab heute mit der üblichen Frist fällig.
      </p>
    </FormDialog>
  );
}
