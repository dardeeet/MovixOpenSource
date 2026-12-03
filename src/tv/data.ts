/**
 * Données de l'interface TV webOS : TMDB (via le cache de `profile/storage`),
 * « Reprendre » et « Ma liste » lus dans le localStorage du site, pour rester
 * synchronisés avec le compte (`/api/sync`) comme sur le web.
 */
import { fetchTmdb } from '@/components/profile/storage';
import { encodeId } from '@/utils/idEncoder';

export type MediaType = 'movie' | 'tv';

export interface TvTitle {
  id: number;
  type: MediaType;
  title: string;
  overview: string;
  poster: string | null;
  backdrop: string | null;
  year: string;
  rating: number | null;
  genreIds: number[];
  /** Reprendre : épisode, avancement (0-100) et temps restant. */
  season?: number;
  episode?: number;
  progress?: number;
  remainingMinutes?: number | null;
}

type RawTitle = {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  genre_ids?: number[];
  genres?: Array<{ id: number }>;
};

export const tmdbImage = (path: string | null | undefined, size: 'w342' | 'w500' | 'w780' | 'w1280' | 'original') =>
  path ? `https://image.tmdb.org/t/p/${size}${path}` : '';

export function toTitle(raw: RawTitle, fallbackType?: MediaType): TvTitle | null {
  const type = raw.media_type === 'movie' || raw.media_type === 'tv' ? raw.media_type : fallbackType;
  if (!type || typeof raw.id !== 'number') return null;
  const date = raw.release_date || raw.first_air_date || '';
  return {
    id: raw.id,
    type,
    title: raw.title || raw.name || '',
    overview: raw.overview || '',
    poster: raw.poster_path || null,
    backdrop: raw.backdrop_path || null,
    year: date.slice(0, 4),
    rating: typeof raw.vote_average === 'number' && raw.vote_average > 0 ? raw.vote_average : null,
    genreIds: raw.genre_ids || (raw.genres || []).map((genre) => genre.id),
  };
}

/** Liste TMDB paginée (`results`) ; les personnes et titres incomplets sont écartés. */
export async function fetchTitles(path: string, type?: MediaType): Promise<TvTitle[]> {
  const data = await fetchTmdb<{ results?: RawTitle[] }>(path);
  return (data?.results || [])
    .map((raw) => toTitle(raw, type))
    .filter((title): title is TvTitle => Boolean(title && title.title && (title.poster || title.backdrop)));
}

const genreCache = new Map<MediaType, Promise<Map<number, string>>>();

export function fetchGenres(type: MediaType): Promise<Map<number, string>> {
  let cached = genreCache.get(type);
  if (!cached) {
    cached = fetchTmdb<{ genres?: Array<{ id: number; name: string }> }>(`/genre/${type}/list`).then(
      (data) => new Map((data?.genres || []).map((genre) => [genre.id, genre.name] as [number, string])),
    );
    genreCache.set(type, cached);
  }
  return cached;
}

export const detailsPath = (title: Pick<TvTitle, 'id' | 'type'>) => `/${title.type}/${encodeId(title.id)}`;

export const watchPath = (type: MediaType, id: number, season?: number, episode?: number) =>
  type === 'movie'
    ? `/watch/movie/${encodeId(id)}`
    : `/watch/tv/${encodeId(id)}/s/${season || 1}/e/${episode || 1}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function readProgress(type: MediaType, id: number, season?: number, episode?: number) {
  const key = type === 'movie' ? `progress_${id}` : `progress_tv_${id}_s${season}_e${episode}`;
  const data = readJson<{ position?: number; duration?: number } | null>(key, null);
  if (!data?.position || !data?.duration) return { progress: 0, remainingMinutes: null as number | null };
  return {
    progress: Math.min(100, (data.position / data.duration) * 100),
    remainingMinutes: Math.max(0, Math.round((data.duration - data.position) / 60)),
  };
}

type ContinueEntry = { id: number; type: MediaType; season?: number; episode?: number; lastAccessed: number };

/** Entrées de `continueWatching` (formats objet et ancien tableau), les plus récentes d'abord. */
function readContinueEntries(): ContinueEntry[] {
  const data = readJson<unknown>('continueWatching', {});
  type Raw = { id?: unknown; media_type?: unknown; lastAccessed?: unknown; currentEpisode?: { season?: unknown; episode?: unknown } };
  const time = (value: unknown) => {
    const parsed = Date.parse(typeof value === 'string' ? value : '');
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const entries: ContinueEntry[] = [];
  const push = (value: unknown, type: MediaType) => {
    const raw = (value && typeof value === 'object' ? value : { id: value }) as Raw;
    if (typeof raw.id !== 'number') return;
    if (type === 'tv') {
      entries.push({
        id: raw.id,
        type,
        season: Number(raw.currentEpisode?.season) || 1,
        episode: Number(raw.currentEpisode?.episode) || 1,
        lastAccessed: time(raw.lastAccessed),
      });
    } else {
      entries.push({ id: raw.id, type, lastAccessed: time(raw.lastAccessed) });
    }
  };
  if (Array.isArray(data)) {
    data.forEach((item) => push(item, (item as Raw)?.media_type === 'tv' ? 'tv' : 'movie'));
  } else if (data && typeof data === 'object') {
    const { movies, tv } = data as { movies?: unknown[]; tv?: unknown[] };
    (Array.isArray(movies) ? movies : []).forEach((item) => push(item, 'movie'));
    (Array.isArray(tv) ? tv : []).forEach((item) => push(item, 'tv'));
  }
  return entries.sort((a, b) => b.lastAccessed - a.lastAccessed);
}

/** Rangée « Reprendre » : titres commencés et pas finis (moins de 95 %). */
export async function fetchContinueWatching(limit = 12): Promise<TvTitle[]> {
  const entries = readContinueEntries()
    .map((entry) => ({ entry, ...readProgress(entry.type, entry.id, entry.season, entry.episode) }))
    .filter(({ progress }) => progress < 95)
    .slice(0, limit);
  const titles = await Promise.all(entries.map(async ({ entry, progress, remainingMinutes }): Promise<TvTitle | null> => {
    const title = toTitle((await fetchTmdb<RawTitle>(`/${entry.type}/${entry.id}`)) || {}, entry.type);
    return title ? { ...title, season: entry.season, episode: entry.episode, progress, remainingMinutes } : null;
  }));
  return titles.filter((title): title is TvTitle => Boolean(title));
}

/** Reprise d'une série : dernier épisode ouvert d'après `continueWatching`. */
export function readSeriesResume(id: number): { season: number; episode: number; progress: number } | null {
  const entry = readContinueEntries().find((candidate) => candidate.type === 'tv' && candidate.id === id);
  if (!entry) return null;
  const season = entry.season || 1;
  const episode = entry.episode || 1;
  return { season, episode, progress: readProgress('tv', id, season, episode).progress };
}

type WatchlistEntry = { id?: number; type?: string; title?: string; name?: string; poster_path?: string | null; addedAt?: string };

/** « Ma liste » : même stockage que le site (`watchlist_movie`, `watchlist_tv`). */
export function readWatchlist(): TvTitle[] {
  const items: Array<TvTitle & { addedAt: number }> = [];
  (['movie', 'tv'] as const).forEach((type) => {
    const list = readJson<unknown>(`watchlist_${type}`, []);
    (Array.isArray(list) ? (list as WatchlistEntry[]) : []).forEach((entry) => {
      if (typeof entry?.id !== 'number') return;
      items.push({
        id: entry.id,
        type,
        title: entry.title || entry.name || '',
        overview: '',
        poster: entry.poster_path || null,
        backdrop: null,
        year: '',
        rating: null,
        genreIds: [],
        addedAt: Date.parse(entry.addedAt || '') || 0,
      });
    });
  });
  return items.sort((a, b) => b.addedAt - a.addedAt);
}

export function isInWatchlist(type: MediaType, id: number): boolean {
  const list = readJson<unknown>(`watchlist_${type}`, []);
  return Array.isArray(list) && list.some((entry) => (entry as WatchlistEntry)?.id === id);
}

/** Ajoute ou retire ; renvoie le nouvel état, ou `null` si la liste est illisible. */
export function toggleWatchlist(title: Pick<TvTitle, 'id' | 'type' | 'title' | 'poster'>): boolean | null {
  const key = `watchlist_${title.type}`;
  const list = readJson<unknown>(key, []);
  // Une liste illisible n'est jamais écrasée.
  if (!Array.isArray(list)) return null;
  const exists = list.some((entry) => (entry as WatchlistEntry)?.id === title.id);
  const next = exists
    ? list.filter((entry) => (entry as WatchlistEntry)?.id !== title.id)
    : [...list, { id: title.id, type: title.type, title: title.title, poster_path: title.poster, addedAt: new Date().toISOString() }];
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    return null;
  }
  return !exists;
}
