import React, { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Backdrop, PosterCard, Rail, titleKey } from './components';
import { fetchGenres, fetchTitles, type MediaType, type TvTitle } from './data';
import { Hero } from './TvHome';
import { useInitialFocus } from './focus';

interface Row {
  key: string;
  label: string;
  titles: TvTitle[];
}

/** Genres affichés en premier ; les autres suivent dans l'ordre de TMDB. */
const FEATURED_GENRES: Record<MediaType, number[]> = {
  movie: [28, 35, 27, 878, 53, 16, 10749, 18, 12, 80],
  tv: [10759, 35, 18, 80, 10765, 16, 9648, 10751, 99],
};

/** Catalogue Films ou Séries : populaires, puis une rangée par genre. */
const TvBrowse: React.FC = () => {
  const { t } = useTranslation();
  const params = useParams();
  const type: MediaType = params.type === 'tv' ? 'tv' : 'movie';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [featured, setFeatured] = useState<TvTitle | null>(null);
  const focusTimer = useRef<number>();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    void fetchGenres(type).then(async (names) => {
      const genreIds = FEATURED_GENRES[type].filter((id) => names.has(id));
      const lists = await Promise.all([
        fetchTitles(`/trending/${type}/week`, type),
        fetchTitles(`/${type}/popular`, type),
        ...genreIds.map((id) => fetchTitles(`/discover/${type}?with_genres=${id}&sort_by=popularity.desc&vote_count.gte=50`, type)),
      ]);
      if (cancelled) return;
      const next: Row[] = [
        { key: 'trending', label: t('tvui.rows.trending'), titles: lists[0] },
        { key: 'popular', label: t('tvui.rows.popular'), titles: lists[1] },
        ...genreIds.map((id, index) => ({ key: `genre-${id}`, label: names.get(id) || '', titles: lists[index + 2] })),
      ].filter((row) => row.titles.length > 0);
      setRows(next);
      setFeatured(next[0]?.titles[0] || null);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(focusTimer.current);
    };
  }, [type, t]);

  useInitialFocus(rows !== null, root);

  const onFocusTitle = (title: TvTitle) => {
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => setFeatured(title), 180);
  };

  return (
    <div className="tvui-screen tvui-home" ref={root} key={type}>
      <Backdrop path={featured?.backdrop} />
      <Hero title={featured} />
      <div className="tvui-rows">
        {rows === null ? <div className="tvui-loading">{t('tvui.loading')}</div> : null}
        {(rows || []).map((row, rowIndex) => (
          <Rail key={row.key} label={row.label}>
            {row.titles.map((title, index) => (
              <PosterCard
                key={titleKey(title)}
                title={title}
                rowKey={row.key}
                first={rowIndex === 0 && index === 0}
                onFocusTitle={onFocusTitle}
              />
            ))}
          </Rail>
        ))}
      </div>
    </div>
  );
};

export default TvBrowse;
