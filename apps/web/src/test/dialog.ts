import type { ComponentProps } from 'react';
import type { BegruendungsDialog } from '../components/ui/client';

/**
 * Eigenschaften, mit denen eine Seite einen Dialog öffnet. Tests prüfen daran
 * die versteckten Felder: Gerendert würden sie erst nach dem Öffnen.
 */
export type DialogProps = Partial<ComponentProps<typeof BegruendungsDialog>>;
