import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AudioLines, ChevronRight, Layers, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import type HlsType from 'hls.js';
import { fetchTmdb } from '@/components/profile/storage';
import { getTmdbId } from '@/utils/idEncoder';
import { isWebosRelayUp } from '@/platform/webosIpk';
import { loadHlsModule } from '@/utils/loadHlsModule';
import { readLocalStorage, writeLocalStorage } from '@/utils/browserStorage';
import { watchPath, type MediaType } from '../data';
import { loadSources, type PlaybackSource, type RouteStatus } from './sources';

/** Touches télécommande webOS (keyCode) en plus des `key` standard. */
const KEY = { back: 461, play: 415, pause: 19, stop: 413, ff: 417, rew: 412 };
const HIDE_DELAY = 4000;
const SEEK_STEP = 10;
/** Sans démarrage dans ce délai, on passe à la source suivante. */
const START_TIMEOUT = 25000;

type Panel = null | 'sources' | 'audio';

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = readLocalStorage(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** « Reprendre » du site : l'entrée du titre passe en tête de `continueWatching`. */
function touchContinueWatching(type: MediaType, id: number, season: number, episode: number) {
  if (readLocalStorage('settings_disable_history') === 'true') return;
  const data = readJson<{ movies?: unknown[]; tv?: unknown[] }>('continueWatching', {});
  if (Array.isArray(data) || typeof data !== 'object') return;
  const now = new Date().toISOString();
  const idOf = (item: unknown) => (typeof item === 'number' ? item : (item as { id?: number } | null)?.id);
  if (type === 'movie') {
    const movies = (Array.isArray(data.movies) ? data.movies : []).filter((item) => idOf(item) !== id);
    data.movies = [{ id, lastAccessed: now }, ...movies];
  } else {
    const shows = (Array.isArray(data.tv) ? data.tv : []).filter((item) => idOf(item) !== id);
    data.tv = [{ id, currentEpisode: { season, episode }, lastAccessed: now }, ...shows];
  }
  writeLocalStorage('continueWatching', JSON.stringify(data));
}

interface TitleInfo {
  title: string;
  episodeName?: string;
  next?: { season: number; episode: number } | null;
}

/**
 * Lecteur de l'appli webOS : vidéo plein écran (hls.js), commandes à la
 * télécommande, choix de la source et de la piste audio. Sur le modèle de
 * l'appli Android TV (app-tv/…/ui/player/PlayerScreen.kt, maquette 3-player).
 */
const TvPlayer: React.FC<{ type: MediaType }> = ({ type }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const id = Number(getTmdbId(params.tmdbid || '') || params.tmdbid);
  const season = Number(params.season) || 1;
  const episode = Number(params.episode) || 1;
  const progressKey = type === 'movie' ? `progress_${id}` : `progress_tv_${id}_s${season}_e${episode}`;

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const hideTimer = useRef<number>();
  const startTimer = useRef<number>();
  const resumeApplied = useRef(false);

  const [info, setInfo] = useState<TitleInfo>({ title: '' });
  const [sources, setSources] = useState<PlaybackSource[]>([]);
  const [routes, setRoutes] = useState<RouteStatus[]>([]);
  const [routesDone, setRoutesDone] = useState(false);
  const [current, setCurrent] = useState<PlaybackSource | null>(null);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [controls, setControls] = useState(true);
  const [focus, setFocus] = useState(2); // index dans la rangée de boutons ; -1 = barre
  const [panel, setPanel] = useState<Panel>(null);
  const [panelIndex, setPanelIndex] = useState(0);
  const [audioTracks, setAudioTracks] = useState<Array<{ id: number; name: string }>>([]);
  const [audioTrack, setAudioTrack] = useState(-1);

  // ---- Titre et épisode suivant ------------------------------------------
  useEffect(() => {
    let cancelled = false;
    if (type === 'movie') {
      void fetchTmdb<{ title?: string }>(`/movie/${id}`).then((data) => {
        if (!cancelled) setInfo({ title: data?.title || '' });
      });
    } else {
      void Promise.all([
        fetchTmdb<{ name?: string; seasons?: Array<{ season_number: number; episode_count: number }> }>(`/tv/${id}`),
        fetchTmdb<{ episodes?: Array<{ episode_number: number; name?: string }> }>(`/tv/${id}/season/${season}`),
      ]).then(([show, seasonData]) => {
        if (cancelled) return;
        const episodes = seasonData?.episodes || [];
        const name = episodes.find((item) => item.episode_number === episode)?.name;
        let next: TitleInfo['next'] = null;
        if (episodes.some((item) => item.episode_number === episode + 1)) {
          next = { season, episode: episode + 1 };
        } else if ((show?.seasons || []).some((item) => item.season_number === season + 1 && item.episode_count > 0)) {
          next = { season: season + 1, episode: 1 };
        }
        setInfo({ title: show?.name || '', episodeName: name, next });
      });
    }
    touchContinueWatching(type, id, season, episode);
    return () => {
      cancelled = true;
    };
  }, [type, id, season, episode]);

  // ---- Sources -------------------------------------------------------------
  useEffect(() => {
    return loadSources(type, id, season, episode, (list, statuses, done) => {
      setSources(list);
      setRoutes(statuses);
      setRoutesDone(done);
    });
  }, [type, id, season, episode]);

  // Première source disponible, puis la suivante non essayée à chaque échec.
  useEffect(() => {
    if (current && !failed.has(current.key)) return;
    const next = sources.find((source) => !failed.has(source.key));
    if (next && next !== current) setCurrent(next);
  }, [sources, failed, current]);

  const markFailed = useCallback((source: PlaybackSource | null) => {
    if (!source) return;
    setFailed((previous) => new Set(previous).add(source.key));
    setStarted(false);
  }, []);

  // ---- Lecture -------------------------------------------------------------
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !current) return undefined;
    let destroyed = false;
    resumeApplied.current = false;
    setStarted(false);
    setAudioTracks([]);

    window.clearTimeout(startTimer.current);
    startTimer.current = window.setTimeout(() => markFailed(current), START_TIMEOUT);

    const playNative = () => {
      video.src = current.url;
      void video.play().catch(() => undefined);
    };

    if (current.kind === 'file') {
      playNative();
    } else {
      void loadHlsModule()
        .then((module) => {
          if (destroyed) return;
          const Hls = module.default;
          if (!Hls.isSupported()) {
            playNative();
            return;
          }
          // Pas de worker : sous file://, son chargement peut échouer selon le firmware.
          const hls = new Hls({ enableWorker: false, maxBufferLength: 30 });
          hlsRef.current = hls;
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            void video.play().catch(() => undefined);
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            setAudioTracks(hls.audioTracks.map((track, index) => ({ id: index, name: track.name || track.lang || `Piste ${index + 1}` })));
            setAudioTrack(hls.audioTrack);
          });
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
              return;
            }
            markFailed(current);
          });
          hls.loadSource(current.url);
          hls.attachMedia(video);
        })
        .catch(() => markFailed(current));
    }

    return () => {
      destroyed = true;
      window.clearTimeout(startTimer.current);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.removeAttribute('src');
      video.load();
    };
  }, [current, markFailed]);

  const saveProgress = useCallback(() => {
    const video = videoRef.current;
    if (!video || !started || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const position = video.currentTime;
    if (position < 30) return;
    const finished = position / video.duration >= 0.95;
    writeLocalStorage(
      progressKey,
      JSON.stringify({ position: finished ? video.duration : position, duration: video.duration, timestamp: new Date().toISOString() }),
    );
  }, [progressKey, started]);

  useEffect(() => {
    const timer = window.setInterval(saveProgress, 10000);
    return () => {
      window.clearInterval(timer);
      saveProgress();
    };
  }, [saveProgress]);

  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video || resumeApplied.current) return;
    resumeApplied.current = true;
    const saved = readJson<{ position?: number; duration?: number } | null>(progressKey, null);
    if (saved?.position && saved.duration && saved.position / saved.duration < 0.95 && saved.position > 30) {
      video.currentTime = saved.position;
    }
  };

  const onPlaying = () => {
    window.clearTimeout(startTimer.current);
    setStarted(true);
    setPlaying(true);
  };

  const onError = () => {
    // Erreurs de <video> en lecture directe (MP4, HLS natif) ; hls.js a les siennes.
    if (!hlsRef.current) markFailed(current);
  };

  const goNext = useCallback(() => {
    if (type === 'tv' && info.next) {
      saveProgress();
      navigate(watchPath('tv', id, info.next.season, info.next.episode), { replace: true });
    }
  }, [type, info.next, id, navigate, saveProgress]);

  // ---- Commandes ---------------------------------------------------------
  const showControls = useCallback(() => {
    setControls(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setControls(false);
    }, HIDE_DELAY);
  }, []);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, []);

  const seekBy = useCallback((delta: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(video.duration - 1, video.currentTime + delta));
    setTime(video.currentTime);
  }, []);

  const buttons = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [
      { id: 'sources', label: t('tvui.player.sources') },
      { id: 'rew', label: t('tvui.player.back10') },
      { id: 'play', label: t(playing ? 'tvui.player.pause' : 'tvui.player.play') },
      { id: 'ff', label: t('tvui.player.forward10') },
    ];
    if (audioTracks.length > 1) list.push({ id: 'audio', label: t('tvui.player.audio') });
    if (type === 'tv' && info.next) list.push({ id: 'next', label: t('tvui.player.nextEpisode') });
    return list;
  }, [t, playing, audioTracks.length, type, info.next]);

  const activate = useCallback((buttonId: string) => {
    if (buttonId === 'play') togglePlay();
    else if (buttonId === 'rew') seekBy(-SEEK_STEP);
    else if (buttonId === 'ff') seekBy(SEEK_STEP);
    else if (buttonId === 'next') goNext();
    else if (buttonId === 'sources') {
      setPanel('sources');
      setPanelIndex(Math.max(0, sources.findIndex((source) => source.key === current?.key)));
    } else if (buttonId === 'audio') {
      setPanel('audio');
      setPanelIndex(Math.max(0, audioTrack));
    }
  }, [togglePlay, seekBy, goNext, sources, current, audioTrack]);

  const selectPanelItem = useCallback(() => {
    if (panel === 'sources') {
      const source = sources[panelIndex];
      if (source) {
        setFailed((previous) => {
          const next = new Set(previous);
          next.delete(source.key);
          return next;
        });
        setCurrent(source);
      }
    } else if (panel === 'audio' && hlsRef.current) {
      hlsRef.current.audioTrack = panelIndex;
      setAudioTrack(panelIndex);
    }
    setPanel(null);
  }, [panel, panelIndex, sources]);

  // Écouteur en capture sur `window` : passe avant la navigation aux flèches
  // et la touche Retour globales du mode TV (posées sur `document`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const code = event.keyCode;
      const keyName = event.key;
      const isBack = code === KEY.back || keyName === 'Escape' || keyName === 'GoBack' || keyName === 'BrowserBack';
      let handled = true;

      if (code === KEY.play || keyName === 'MediaPlay') void videoRef.current?.play();
      else if (code === KEY.pause || keyName === 'MediaPause') videoRef.current?.pause();
      else if (keyName === 'MediaPlayPause') togglePlay();
      else if (code === KEY.ff || keyName === 'MediaFastForward') seekBy(SEEK_STEP);
      else if (code === KEY.rew || keyName === 'MediaRewind') seekBy(-SEEK_STEP);
      else if (code === KEY.stop || keyName === 'MediaStop') navigate(-1);
      else if (panel) {
        const count = panel === 'sources' ? sources.length : audioTracks.length;
        if (isBack || keyName === 'ArrowLeft') setPanel(null);
        else if (keyName === 'ArrowUp') setPanelIndex((index) => Math.max(0, index - 1));
        else if (keyName === 'ArrowDown') setPanelIndex((index) => Math.min(count - 1, index + 1));
        else if (keyName === 'Enter') selectPanelItem();
        else handled = false;
      } else if (isBack) {
        if (controls && videoRef.current && !videoRef.current.paused) setControls(false);
        else {
          saveProgress();
          navigate(-1);
        }
      } else if (!controls) {
        // Commandes masquées : gauche/droite avancent, OK met en pause.
        if (keyName === 'ArrowLeft') seekBy(-SEEK_STEP);
        else if (keyName === 'ArrowRight') seekBy(SEEK_STEP);
        else if (keyName === 'Enter') togglePlay();
        showControls();
      } else {
        if (keyName === 'ArrowLeft') {
          if (focus === -1) seekBy(event.repeat ? 3 * SEEK_STEP : -SEEK_STEP);
          else setFocus((index) => Math.max(0, index - 1));
        } else if (keyName === 'ArrowRight') {
          if (focus === -1) seekBy(event.repeat ? 3 * SEEK_STEP : SEEK_STEP);
          else setFocus((index) => Math.min(buttons.length - 1, index + 1));
        } else if (keyName === 'ArrowUp') setFocus(-1);
        else if (keyName === 'ArrowDown') setFocus((index) => (index === -1 ? 2 : index));
        else if (keyName === 'Enter') {
          if (focus === -1) togglePlay();
          else if (buttons[focus]) activate(buttons[focus].id);
        } else handled = false;
        showControls();
      }

      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [panel, sources.length, audioTracks.length, controls, focus, buttons, activate, selectPanelItem, showControls, togglePlay, seekBy, navigate, saveProgress]);

  useEffect(() => {
    if (focus >= buttons.length) setFocus(buttons.length - 1);
  }, [buttons.length, focus]);

  // ---- Rendu ---------------------------------------------------------------
  const progress = duration > 0 ? (time / duration) * 100 : 0;
  const bufferedPct = duration > 0 ? (buffered / duration) * 100 : 0;
  const allFailed = routesDone && sources.length > 0 && sources.every((source) => failed.has(source.key));
  const noSource = routesDone && sources.length === 0;
  const status = !started
    ? noSource
      ? t(isWebosRelayUp() ? 'tvui.player.noSource' : 'tvui.player.relayDown')
      : allFailed
        ? t('tvui.player.allFailed')
        : current
          ? t('tvui.player.loadingSource', { name: `${current.language || ''} ${current.provider}`.trim() })
          : t('tvui.player.searching')
    : null;
  const subtitle = type === 'tv'
    ? `${t('tvui.episodeShort', { season, episode })}${info.episodeName ? `, ${info.episodeName}` : ''}`
    : '';

  const iconFor = (buttonId: string) => {
    switch (buttonId) {
      case 'sources': return <Layers />;
      case 'rew': return <RotateCcw />;
      case 'ff': return <RotateCw />;
      case 'play': return playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />;
      case 'audio': return <AudioLines />;
      default: return <ChevronRight />;
    }
  };

  return (
    <div className={`tvui-player${controls || !started || panel ? ' is-chrome' : ''}`}>
      <video
        ref={videoRef}
        className="tvui-player-video"
        playsInline
        onLoadedMetadata={onLoadedMetadata}
        onPlaying={onPlaying}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          setControls(true);
          saveProgress();
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          setTime(video.currentTime);
          setDuration(Number.isFinite(video.duration) ? video.duration : 0);
          if (video.buffered.length) setBuffered(video.buffered.end(video.buffered.length - 1));
        }}
        onEnded={() => {
          saveProgress();
          if (type === 'tv' && info.next) goNext();
        }}
        onError={onError}
      />

      <div className="tvui-player-top">
        <div className="tvui-player-kicker">{type === 'tv' ? info.title : t('tvui.movie')}</div>
        <div className="tvui-player-title">{type === 'tv' ? subtitle : info.title}</div>
      </div>

      {status ? (
        <div className="tvui-player-status">
          {!noSource && !allFailed ? <span className="tvui-spinner" /> : null}
          <span>{status}</span>
          {noSource || allFailed ? <span className="tvui-player-hint">{t('tvui.player.backHint')}</span> : null}
        </div>
      ) : null}

      <div className="tvui-player-bottom">
        <div className={`tvui-player-bar${focus === -1 ? ' is-focused' : ''}`}>
          <span className="tvui-player-buffered" style={{ width: `${bufferedPct}%` }} />
          <span className="tvui-player-played" style={{ width: `${progress}%` }} />
          <span className="tvui-player-knob" style={{ left: `${progress}%` }} />
        </div>
        <div className="tvui-player-times">
          <span>{formatTime(time)}</span>
          <span>-{formatTime(Math.max(0, duration - time))}</span>
        </div>
        <div className="tvui-player-row">
          <div className="tvui-player-chips">
            {current?.language ? <span className="tvui-chip">{current.language}</span> : null}
            {current ? <span className="tvui-chip">{current.provider}</span> : null}
          </div>
          <div className="tvui-player-buttons">
            {buttons.map((button, index) => (
              <span
                key={button.id}
                className={`tvui-player-button${button.id === 'play' ? ' is-main' : ''}${button.id === 'next' ? ' is-pill' : ''}${focus === index ? ' is-focused' : ''}`}
                aria-label={button.label}
              >
                {iconFor(button.id)}
                {button.id === 'next' ? <span>{button.label}</span> : null}
              </span>
            ))}
          </div>
          <div className="tvui-player-focus-label">{focus >= 0 && buttons[focus] ? buttons[focus].label : ''}</div>
        </div>
      </div>

      {panel ? (
        <div className="tvui-player-panel">
          <h2>{t(panel === 'sources' ? 'tvui.player.sources' : 'tvui.player.audio')}</h2>
          <div className="tvui-player-panel-list">
            {(panel === 'sources' ? sources : audioTracks).map((item, index) => {
              const isSource = panel === 'sources';
              const source = item as PlaybackSource;
              const label = isSource
                ? `${source.language || '?'} · ${source.provider}${source.label ? ` · ${source.label}` : ''}`
                : (item as { name: string }).name;
              const active = isSource ? source.key === current?.key : index === audioTrack;
              const broken = isSource && failed.has(source.key);
              return (
                <div
                  key={isSource ? source.key : index}
                  className={`tvui-player-panel-item${index === panelIndex ? ' is-focused' : ''}${active ? ' is-active' : ''}${broken ? ' is-broken' : ''}`}
                  ref={(element) => {
                    if (element && index === panelIndex) element.scrollIntoView({ block: 'nearest' });
                  }}
                >
                  <span>{label}</span>
                  <span className="tvui-player-panel-tag">{isSource ? source.kind.toUpperCase() : ''}</span>
                </div>
              );
            })}
          </div>
          {panel === 'sources' ? (
            <div className="tvui-player-routes">
              {routes.map((route) => (
                <span key={route.provider} className={`tvui-route is-${route.state}`}>
                  {route.provider}{' '}
                  {route.state === 'ok' ? route.count : route.state === 'pending' ? '…' : route.state === 'error' ? `✕ ${route.detail || ''}` : route.detail ? `0 (${route.detail})` : '0'}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

/** Clé sur l'écran : changer d'épisode repart d'un lecteur neuf. */
const KeyedTvPlayer: React.FC<{ type: MediaType }> = ({ type }) => {
  const params = useParams();
  return <TvPlayer key={`${type}-${params.tmdbid}-${params.season}-${params.episode}`} type={type} />;
};

export default KeyedTvPlayer;
