import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter';
import { DARSTELLUNG_SKRIPT } from '@/components/ui/darstellung';
import { DarstellungNachziehen } from '@/components/ui/darstellung-nachziehen';
import './taxtronik.css';
import './app.css';

export const metadata: Metadata = {
  title: { default: 'Tax-CMS', template: '%s · Tax-CMS' },
  description: 'Tax Compliance Management System – Branchenpaket E-Commerce',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="de" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: DARSTELLUNG_SKRIPT }} />
      </head>
      <body>
        <DarstellungNachziehen />
        {children}
      </body>
    </html>
  );
}
