import type { MandantRolle } from '@tcms/domain';
import type { PersonOption } from '@/components/ereignisse/folge-zeile';
import { ohneTitel } from '@/components/namen';
import type { PersonInfo } from '@/components/profil/profil-formular';
import type { TcmsKontext } from '@/server/kontext';

/** Auswählbare Personen beider Seiten, etwa als Verantwortliche einer Maßnahme. */
export function personOptionen(
  ctx: Pick<TcmsKontext, 'personen' | 'mandantPersonen'>,
): PersonOption[] {
  return [
    ...[...ctx.personen.values()]
      .filter((p) => p.art === 'KANZLEI')
      .map((p) => ({ id: p.id, label: `${ohneTitel(p.name)} (Kanzlei)` })),
    ...ctx.mandantPersonen.map((p) => ({ id: p.id, label: `${p.name} (Mandant)` })),
  ];
}

const ANSPRECHROLLE: Partial<Record<MandantRolle, string>> = {
  GESETZLICHER_VERTRETER: 'Gesetzliche Vertretung',
  TAX_COMPLIANCE_BEAUFTRAGTER: 'Tax-Compliance-Beauftragte:r',
};

/** Ansprechpersonen des Mandanten im Geschäftsprofil, mit genau den Angaben für die Anzeige. */
export function ansprechpersonen(personen: TcmsKontext['mandantPersonen']): PersonInfo[] {
  return personen.flatMap((p) => {
    const rolle = p.mandantRolle ? ANSPRECHROLLE[p.mandantRolle] : undefined;
    return rolle ? [{ id: p.id, name: p.name, funktion: p.funktion, rolle }] : [];
  });
}
