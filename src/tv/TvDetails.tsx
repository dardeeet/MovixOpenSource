import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, Play, Plus } from 'lucide-react';
import { fetchTmdb } from '@/components/profile/storage';
import { getTmdbId } from '@/utils/idEncoder';
import { Backdrop, MetaLine, PosterCard, Rail, titleKey } from './components';
import {
  isInWatchlist,
  readProgress,
  readSeriesResume,
  tmdbImage,
  toTitle,
  toggleWatchlist,
  watchPath,
  type MediaType,
  type TvTitle,
} from './data';
import { useInitialFocus } from './focus';

interface Details {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  backdrop_path?: string | null;
  poster_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  runtime?: number;
  genres?: Array<{ id: number; name: string }>;
  seasons?: Array<{ season_number: number; name: string; episode_count: number }>;
  recommendations?: { results?: Parameters<typeof toTitle>[0][] };
  similar?: { results?: Parameters<typeof toTitle>[0][] };
}

interface Episode {
  episode_number: number;
  name?: string;
  overview?: string;
  still_path?: string | null;
  runtime?: number | null;
}

const formatRuntime = (minutes?: number) => {
  if (!minutes) return null;
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
};

/** Fiche film ou série : actions, saisons et épisodes, titres similaires. */
const TvDetails: React.FC<{ type: MediaType }> = ({ type }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const id = Number(getTmdbId(params.id || '') || params.id);
  const [details, setDetails] = useState<Details | null>(null);
  const [failed, setFailed] = useState(false);
  const [inList, setInList] = useState(() => isInWatchlist(type, id));
  const [season, setSeason] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setDetails(null);
    setFailed(false);
    void fetchTmdb<Details>(`/${type}/${id}?append_to_response=recommendations,similar`).then((data) => {
      if (cancelled) return;
      if (!data) {
        setFailed(true);
        return;
      }
      setDetails(data);
      if (type === 'tv') {
        const resume = readSeriesResume(id);
        const seasons = (data.seasons || []).filter((item) => item.season_number > 0 && item.episode_count > 0);
        setSeason(resume?.season || seasons[0]?.season_number || 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [type, id]);

  useEffect(() => {
    if (type !== 'tv' || season === null) return undefined;
    let cancelled = false;
    setEpisodes(null);
    void fetchTmdb<{ episodes?: Episode[] }>(`/tv/${id}/season/${season}`).then((data) => {
      if (!cancelled) setEpisodes(data?.episodes || []);
    });
    return () => {
      cancelled = true;
    };
  }, [type, id, season]);

  useInitialFocus(details !== null, root);

  if (failed) {
    return (
      <div className="tvui-screen tvui-details" ref={root}>
        <div className="tvui-loading">{t('tvui.loadError')}</div>
        <button type="button" className="tvui-button" onClick={() => navigate(-1)}>{t('tvui.back')}</button>
      </div>
    );
  }
  if (!details) {
    return (
      <div className="tvui-screen tvui-details" ref={root}>
        <div className="tvui-loading">{t('tvui.loading')}</div>
      </div>
    );
  }

  const title = details.title || details.name || '';
  const year = (details.release_date || details.first_air_date || '').slice(0, 4);
  const genres = (details.genres || []).slice(0, 2).map((genre) => genre.name).join(', ');
  const seasons = (details.seasons || []).filter((item) => item.season_number > 0 && item.episode_count > 0);

  // Bouton principal : reprendre si une lecture est en cours, sinon lancer.
  let playLabel = t('tvui.play');
  let playTarget = watchPath(type, id, 1, 1);
  if (type === 'movie') {
    if (readProgress('movie', id).progress > 0) playLabel = t('tvui.resume');
  } else {
    const resume = readSeriesResume(id);
    if (resume) {
      playLabel = `${t('tvui.resume')} ${t('tvui.episodeShort', { season: resume.season, episode: resume.episode })}`;
      playTarget = watchPath('tv', id, resume.season, resume.episode);
    } else if (seasons[0]) {
      playTarget = watchPath('tv', id, seasons[0].season_number, 1);
    }
  }

  const related = ((details.recommendations?.results?.length ? details.recommendations : details.similar)?.results || [])
    .map((raw) => toTitle(raw, type))
    .filter((item): item is TvTitle => Boolean(item && item.poster));

  const onToggleList = () => {
    const next = toggleWatchlist({ id, type, title, poster: details.poster_path || null });
    if (next !== null) setInList(next);
  };

  return (
    <div className="tvui-screen tvui-details" ref={root}>
      <Backdrop path={details.backdrop_path} />
      <div className="tvui-scroll">
        <div className="tvui-hero tvui-details-hero">
          <div className="tvui-badges">
            <span className="tvui-badge">{t(type === 'movie' ? 'tvui.movie' : 'tvui.series')}</span>
          </div>
          <h1 className="tvui-hero-title">{title}</h1>
          <MetaLine
            rating={details.vote_average}
            items={[
              year,
              type === 'movie' ? formatRuntime(details.runtime) : t('tvui.seasonCount', { count: seasons.length }),
              genres,
            ]}
          />
          {details.overview ? <p className="tvui-hero-overview tvui-details-overview">{details.overview}</p> : null}
          <div className="tvui-actions">
            <button type="button" className="tvui-button tvui-button-primary" data-tvfirst="" onClick={() => navigate(playTarget)}>
              <Play size={30} fill="currentColor" strokeWidth={0} />
              {playLabel}
            </button>
            <button type="button" className="tvui-button" onClick={onToggleList}>
              {inList ? <Check size={30} /> : <Plus size={30} />}
              {t(inList ? 'tvui.inMyList' : 'tvui.addToMyList')}
            </button>
          </div>
        </div>

        {type === 'tv' && seasons.length > 0 ? (
          <section className="tvui-seasons">
            {seasons.length > 1 ? (
              <div className="tvui-tabs">
                {seasons.map((item) => (
                  <button
                    key={item.season_number}
                    type="button"
                    className={`tvui-tab${item.season_number === season ? ' is-active' : ''}`}
                    data-tvkey={`season-${item.season_number}`}
                    onClick={() => setSeason(item.season_number)}
                  >
                    {t('tvui.season', { number: item.season_number })}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="tvui-rail-track tvui-episodes">
              {episodes === null ? <div className="tvui-loading">{t('tvui.loading')}</div> : null}
              {(episodes || []).map((episode) => {
                const progress = readProgress('tv', id, season || 1, episode.episode_number).progress;
                return (
                  <button
                    key={episode.episode_number}
                    type="button"
                    className="tvui-card tvui-episode"
                    data-tvkey={`episode-${season}-${episode.episode_number}`}
                    onClick={() => navigate(watchPath('tv', id, season || 1, episode.episode_number))}
                  >
                    <span className="tvui-wide-image">
                      {episode.still_path ? <img src={tmdbImage(episode.still_path, 'w500')} alt="" loading="lazy" /> : null}
                      <span className="tvui-episode-number">{t('tvui.episodeNumber', { number: episode.episode_number })}</span>
                      {progress > 0 ? <span className="tvui-progress"><span style={{ width: `${progress}%` }} /></span> : null}
                    </span>
                    <span className="tvui-wide-title">{episode.name}</span>
                    <span className="tvui-wide-subtitle">
                      {[formatRuntime(episode.runtime || undefined), episode.overview].filter(Boolean).join('. ')}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {related.length ? (
          <Rail label={t('tvui.rows.related')}>
            {related.map((item) => <PosterCard key={titleKey(item)} title={item} rowKey="related" />)}
          </Rail>
        ) : null}
      </div>
    </div>
  );
};

export default TvDetails;
