import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Delete, Search as SearchIcon } from 'lucide-react';
import { PosterCard, titleKey } from './components';
import { fetchTitles, type TvTitle } from './data';
import { useInitialFocus } from './focus';

const KEYS = 'abcdefghijklmnopqrstuvwxyz1234567890'.split('');

// Requête conservée entre deux visites (retour depuis une fiche).
let lastQuery = '';

/**
 * Recherche à la télécommande : clavier à l'écran à gauche, résultats à
 * droite. Pas de <input> : les flèches y resteraient bloquées (elles
 * appartiennent au curseur de texte). Un clavier physique tape quand même.
 */
const TvSearch: React.FC = () => {
  const { t } = useTranslation();
  const [query, setQuery] = useState(lastQuery);
  const [results, setResults] = useState<TvTitle[] | null>(null);
  const [loading, setLoading] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    lastQuery = query;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fetchTitles(`/search/multi?query=${encodeURIComponent(trimmed)}&include_adult=false`).then((titles) => {
        if (cancelled) return;
        setResults(titles.filter((title) => title.poster));
        setLoading(false);
      });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  // Clavier physique (simulateur, clavier USB) : lettres, chiffres, espace.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key.length === 1 && /[a-z0-9àâäçéèêëîïôöùûü '-]/i.test(event.key)) {
        event.preventDefault();
        setQuery((current) => current + event.key.toLowerCase());
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useInitialFocus(true, root);

  return (
    <div className="tvui-screen tvui-search" ref={root}>
      <div className="tvui-search-panel">
        <div className="tvui-search-field">
          <SearchIcon size={30} />
          <span className={query ? '' : 'is-placeholder'}>{query || t('tvui.searchPlaceholder')}</span>
        </div>
        <div className="tvui-keyboard">
          {KEYS.map((key, index) => (
            <button
              key={key}
              type="button"
              className="tvui-key"
              data-tvkey={`key-${key}`}
              data-tvfirst={index === 0 ? '' : undefined}
              onClick={() => setQuery((current) => current + key)}
            >
              {key}
            </button>
          ))}
        </div>
        <div className="tvui-keyboard-actions">
          <button type="button" className="tvui-key tvui-key-wide" data-tvkey="key-space" onClick={() => setQuery((current) => `${current} `)}>
            {t('tvui.space')}
          </button>
          <button type="button" className="tvui-key" data-tvkey="key-delete" aria-label={t('tvui.delete')} onClick={() => setQuery((current) => current.slice(0, -1))}>
            <Delete size={28} />
          </button>
          <button type="button" className="tvui-key tvui-key-wide" data-tvkey="key-clear" onClick={() => setQuery('')}>
            {t('tvui.clear')}
          </button>
        </div>
      </div>
      <div className="tvui-search-results">
        {loading ? <div className="tvui-loading">{t('tvui.loading')}</div> : null}
        {!loading && results?.length === 0 ? <div className="tvui-loading">{t('tvui.noResults')}</div> : null}
        {!loading && results === null ? <div className="tvui-loading">{t('tvui.searchHint')}</div> : null}
        <div className="tvui-grid">
          {(results || []).map((title) => <PosterCard key={titleKey(title)} title={title} rowKey="search" />)}
        </div>
      </div>
    </div>
  );
};

export default TvSearch;
