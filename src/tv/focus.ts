/**
 * Focus de l'interface TV. La navigation aux flèches est celle du site
 * (`useTvSpatialNav`) ; ici on choisit seulement où atterrir à l'arrivée sur
 * un écran, et on retrouve la dernière carte au retour (touche Retour).
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

const lastFocusByScreen = new Map<string, string>();

/** Mémorise, par écran, la dernière carte focalisée (`data-tvkey`). */
export function useRememberFocus(enabled: boolean): void {
  const location = useLocation();
  useEffect(() => {
    if (!enabled) return undefined;
    const screen = location.pathname;
    const onFocusIn = (event: FocusEvent) => {
      const key = (event.target as HTMLElement | null)?.getAttribute?.('data-tvkey');
      if (key) lastFocusByScreen.set(screen, key);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [enabled, location.pathname]);
}

/**
 * Une fois l'écran prêt : dernière carte mémorisée, sinon l'élément marqué
 * `data-tvfirst`, sinon le premier élément focusable de l'écran.
 */
export function useInitialFocus(ready: boolean, root: React.RefObject<HTMLElement>): void {
  const location = useLocation();
  useEffect(() => {
    if (!ready || !root.current) return;
    const container = root.current;
    const saved = lastFocusByScreen.get(location.pathname);
    const target =
      (saved && container.querySelector<HTMLElement>(`[data-tvkey="${CSS.escape(saved)}"]`)) ||
      container.querySelector<HTMLElement>('[data-tvfirst]') ||
      container.querySelector<HTMLElement>('button, a[href], [tabindex="0"]');
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    // Uniquement à l'arrivée : un nouveau rendu ne doit pas reprendre le focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
}
