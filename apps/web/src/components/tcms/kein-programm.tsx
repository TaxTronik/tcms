import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icon';
import { Leerzustand } from '@/components/ui/leer';

/** Seite eines Mandanten, für den noch kein Tax-CMS angelegt ist. */
export function KeinProgramm({
  icon = 'ShieldCheck',
  text = 'Für diesen Mandanten ist noch kein Tax-CMS eingerichtet.',
  children,
}: {
  icon?: IconName;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="card">
      <Leerzustand icon={icon} text={text}>
        {children}
      </Leerzustand>
    </div>
  );
}

export function EinrichtenLink({ basis }: { basis: string }) {
  return (
    <Link className="btn-primary" href={`${basis}/setup`}>
      <Icon name="Plus" /> Tax-CMS einrichten
    </Link>
  );
}
