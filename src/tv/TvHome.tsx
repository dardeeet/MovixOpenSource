import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Backdrop, MetaLine, PosterCard, Rail, WideCard, titleKey, useResumeSubtitle } from './components';
import { fetchContinueWatching, fetchGenres, fetchTitles, readWatchlist, type TvTitle } from './data';
import { useInitialFocus } from './focus';

interface Row {
  key: string;
  label: string;
  titles: TvTitle[];
  wide?: boolean;
}

/** Rangées de l'accueil, dans l'ordre d'affichage. */
const HOME_ROWS: Array<{ key: string; label: string; path: string; type?: 'movie' | 'tv' }> = [
  { key: 'trending', label: 'tvui.rows.trending', path: '/trending/all/week' },
  { key: 'popularMovies', label: 'tvui.rows.popularMovies', path: '/movie/popular', type: 'movie' },
  { key: 'popularSeries', label: 'tvui.rows.popularSeries', path: '/tv/popular', type: 'tv' },
  { key: 'anime', label: 'tvui.rows.anime', path: '/discover/tv?with_genres=16&with_original_language=ja&sort_by=popularity.desc', type: 'tv' },
  { key: 'topMovies', label: 'tvui.rows.topMovies', path: '/movie/top_rated', type: 'movie' },
  { key: 'topSeries', label: 'tvui.rows.topSeries', path: '/tv/top_rated', type: 'tv' },
];

/** En-tête : titre focalisé, avec son fond. */
export const Hero: React.FC<{ title: TvTitle | null; eyebrow?: string }> = ({ title, eyebrow }) => {
  const { t } = useTranslation();
  const [genres, setGenres] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!title) return undefined;
    void fetchGenres(title.type).then((names) => {
      if (!cancelled) setGenres(title.genreIds.map((id) => names.get(id)).filter((name): name is string => Boolean(name)).slice(0, 2));
    });
    return () => {
      cancelled = true;
    };
  }, [title]);

  if (!title) return <div className="tvui-hero" />;
  return (
    <div className="tvui-hero">
      <div className="tvui-badges">
        <span className="tvui-badge">{t(title.type === 'movie' ? 'tvui.movie' : 'tvui.series')}</span>
        {eyebrow ? <span className="tvui-eyebrow">{eyebrow}</span> : null}
      </div>
      <h1 className="tvui-hero-title">{title.title}</h1>
      <MetaLine rating={title.rating} items={[title.year, genres.join(', ')]} />
      {title.overview ? <p className="tvui-hero-overview">{title.overview}</p> : null}
    </div>
  );
};

const TvHome: React.FC = () => {
  const { t } = useTranslation();
  const resumeSubtitle = useResumeSubtitle();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [featured, setFeatured] = useState<TvTitle | null>(null);
  const focusTimer = useRef<number>();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      fetchContinueWatching(),
      Promise.all(HOME_ROWS.map((row) => fetchTitles(row.path, row.type))),
    ]).then(([resume, lists]) => {
      if (cancelled) return;
      const next: Row[] = [];
      if (resume.length) next.push({ key: 'resume', label: 'tvui.rows.resume', titles: resume, wide: true });
      const myList = readWatchlist();
      HOME_ROWS.forEach((row, index) => {
        if (lists[index].length) next.push({ key: row.key, label: row.label, titles: lists[index] });
        // « Ma liste » juste après les tendances, comme sur le site.
        if (row.key === 'trending' && myList.length) next.push({ key: 'myList', label: 'tvui.rows.myList', titles: myList });
      });
      setRows(next);
      setFeatured(next[0]?.titles[0] || null);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(focusTimer.current);
    };
  }, []);

  useInitialFocus(rows !== null, root);

  // Le fond suit la carte focalisée, avec un court délai pour ne pas recharger
  // une image à chaque carte survolée en maintenant la flèche.
  const onFocusTitle = (title: TvTitle) => {
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => setFeatured(title), 180);
  };

  const eyebrow = featured?.progress ? resumeSubtitle(featured) : undefined;

  return (
    <div className="tvui-screen tvui-home" ref={root}>
      <Backdrop path={featured?.backdrop} />
      <Hero title={featured} eyebrow={eyebrow} />
      <div className="tvui-rows">
        {rows === null ? <div className="tvui-loading">{t('tvui.loading')}</div> : null}
        {rows?.length === 0 ? <div className="tvui-loading">{t('tvui.empty')}</div> : null}
        {(rows || []).map((row, rowIndex) => (
          <Rail key={row.key} label={t(row.label)}>
            {row.titles.map((title, index) =>
              row.wide ? (
                <WideCard
                  key={titleKey(title)}
                  title={title}
                  rowKey={row.key}
                  first={rowIndex === 0 && index === 0}
                  subtitle={resumeSubtitle(title)}
                  onFocusTitle={onFocusTitle}
                />
              ) : (
                <PosterCard
                  key={titleKey(title)}
                  title={title}
                  rowKey={row.key}
                  first={rowIndex === 0 && index === 0}
                  onFocusTitle={onFocusTitle}
                />
              ),
            )}
          </Rail>
        ))}
      </div>
    </div>
  );
};

export default TvHome;
