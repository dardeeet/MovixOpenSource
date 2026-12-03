/**
 * Sources du lecteur TV (appli webOS), sur le modèle de l'appli Android TV
 * (app-tv/…/SourceRepository.kt) : toutes les routes catalogue de la Main API
 * en parallèle. Sans extension ni userscript, seules les sources que le
 * serveur rend directement lisibles sont gardées : `m3u8Url` résolus pour les
 * comptes VIP (`resolve=1` + `x-access-key`, relais signés sans en-têtes),
 * MP4 directs et relais VIP PurStream/KissKH. Les lecteurs embed bruts, qui
 * demandent une extraction locale, sont écartés.
 */
import { getAccessKey, isUserVip } from '@/utils/vipUtils';
import type { MediaType } from '../data';

const MAIN_API = String(import.meta.env.VITE_MAIN_API || '').replace(/\/$/, '');

export type Language = 'VF' | 'VOSTFR' | 'VO';

export interface PlaybackSource {
  key: string;
  url: string;
  kind: 'hls' | 'file';
  provider: string;
  language: Language | null;
  label: string;
}

export interface RouteStatus {
  provider: string;
  state: 'pending' | 'ok' | 'empty' | 'error';
  detail?: string;
  count: number;
}

interface Route {
  provider: string;
  path: string;
  /** PurStream et KissKH : pas de `resolve`, le relais dépend de la clé seule. */
  resolve: boolean;
}

function routesFor(type: MediaType, id: number, season: number, episode: number): Route[] {
  if (type === 'movie') {
    return [
      { provider: 'FStream', path: `/api/fstream/movie/${id}`, resolve: true },
      { provider: 'Wiflix', path: `/api/wiflix/movie/${id}`, resolve: true },
      { provider: 'Viper', path: `/api/cpasmal/movie/${id}`, resolve: true },
      { provider: 'J1F', path: `/api/j1f/movie/${id}`, resolve: true },
      { provider: 'Movix', path: `/api/links/movie/${id}`, resolve: true },
      { provider: 'SwiftFlow', path: `/api/swiftflow/movie/${id}`, resolve: true },
      { provider: 'Coflix', path: `/api/tmdb/movie/${id}`, resolve: true },
      { provider: 'PurStream', path: `/api/purstream/movie/${id}/stream`, resolve: false },
      { provider: 'KissKH', path: `/api/kisskh/movie/${id}`, resolve: false },
    ];
  }
  const q = `season=${season}&episode=${episode}`;
  return [
    { provider: 'FStream', path: `/api/fstream/tv/${id}/season/${season}?episode=${episode}`, resolve: true },
    { provider: 'Wiflix', path: `/api/wiflix/tv/${id}/${season}?episode=${episode}`, resolve: true },
    { provider: 'Viper', path: `/api/cpasmal/tv/${id}/${season}/${episode}?episode=${episode}`, resolve: true },
    { provider: 'J1F', path: `/api/j1f/tv/${id}/season/${season}?episode=${episode}`, resolve: true },
    { provider: 'Movix', path: `/api/links/tv/${id}?${q}`, resolve: true },
    { provider: 'SwiftFlow', path: `/api/swiftflow/tv/${id}/season/${season}?episode=${episode}`, resolve: true },
    { provider: 'Coflix', path: `/api/tmdb/tv/${id}?${q}`, resolve: true },
    { provider: 'Vox', path: `/api/drama/tv/${id}?${q}`, resolve: true },
    { provider: 'PurStream', path: `/api/purstream/tv/${id}/stream?${q}`, resolve: false },
    { provider: 'KissKH', path: `/api/kisskh/tv/${id}?${q}`, resolve: false },
  ];
}

/** Ordre des fournisseurs à langue égale (repris de SourceSelector.kt). */
const PROVIDER_RANK = ['FStream', 'Wiflix', 'Viper', 'J1F', 'Movix', 'SwiftFlow', 'Vox', 'PurStream', 'KissKH', 'Coflix'];
const LANGUAGE_RANK: Array<Language | null> = ['VF', 'VOSTFR', null, 'VO'];

export function languageOf(text: unknown): Language | null {
  if (typeof text !== 'string') return null;
  const value = text.toLowerCase();
  if (/vostfr|vost|subfrench|sub-fr/.test(value)) return 'VOSTFR';
  if (/\bvf[fq0-9]?\b|french|truefrench|français|francais|\bfr\b/.test(value)) return 'VF';
  if (/\bvo\b|english|anglais|\ben\b/.test(value)) return 'VO';
  return null;
}

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Délai max d'une route ; `AbortController` manque à webOS 4 (Chromium 53). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

async function fetchRoute(route: Route, vip: boolean): Promise<unknown> {
  const params = vip && route.resolve ? `${route.path.indexOf('?') >= 0 ? '&' : '?'}resolve=1` : '';
  const headers: Record<string, string> = {};
  const key = getAccessKey();
  if (vip && key) headers['x-access-key'] = key;
  // 202 ou `{pending: true}` : extraction en cours côté serveur, on repasse.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await withTimeout(fetch(`${MAIN_API}${route.path}${params}`, { headers }), 35000);
    if (response.status === 202) {
      await wait(2500);
      continue;
    }
    // Pas de source pour ce titre : la route est vide, avec le code en détail
    // pour le panneau Sources (un 404 partout trahit un refus de l'API).
    if (response.status === 404 || response.status === 204 || response.status === 502) {
      return { __status: response.status };
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (data && typeof data === 'object' && (data as { pending?: boolean }).pending) {
      await wait(2500);
      continue;
    }
    return data;
  }
  return null;
}

const isStreamUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//.test(value) && /(\.m3u8|\.mp4|-proxy\?|\/proxy\/|\/hls\/)/i.test(value);

const kindOf = (url: string): 'hls' | 'file' => (/\.mp4(\?|$)/i.test(url) ? 'file' : 'hls');

/**
 * Parcourt une réponse et collecte les flux lisibles. Les clés de langue
 * (`VFF`, `vostfr`…) donnent la langue des entrées qu'elles contiennent ;
 * pour une série, seules les entrées de l'épisode demandé sont lues.
 */
function collect(data: unknown, provider: string, episode: number | null): PlaybackSource[] {
  const found: PlaybackSource[] = [];
  const seen = new Set<string>();
  const add = (url: string, language: Language | null, label: string) => {
    if (seen.has(url)) return;
    seen.add(url);
    found.push({ key: `${provider}:${url}`, url, kind: kindOf(url), provider, language, label });
  };

  const walk = (node: unknown, language: Language | null, label: string, depth: number): void => {
    if (depth > 8 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, language, label, depth + 1));
      return;
    }
    if (typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;

    // Réponse série avec l'épisode courant isolé : on ne lit que lui.
    if (episode !== null && obj.current_episode && typeof obj.current_episode === 'object') {
      walk(obj.current_episode, language, label, depth + 1);
      return;
    }

    const ownLanguage =
      languageOf(obj.language) || languageOf(obj.lang) || languageOf(obj.version) || languageOf(obj.name) || language;
    const ownLabel = String(obj.player || obj.server || obj.name || obj.quality || label || '').slice(0, 40);

    // `m3u8ByPlayer` : { embedUrl: m3u8 } résolus par le serveur (route links).
    if (obj.m3u8ByPlayer && typeof obj.m3u8ByPlayer === 'object') {
      Object.keys(obj.m3u8ByPlayer as object).forEach((embed) => {
        const url = (obj.m3u8ByPlayer as Record<string, unknown>)[embed];
        if (isStreamUrl(url)) add(url, ownLanguage, label);
      });
    }
    if (isStreamUrl(obj.m3u8Url)) add(obj.m3u8Url, ownLanguage, ownLabel);
    ['url', 'link', 'file', 'src', 'proxyUrl'].forEach((field) => {
      const value = obj[field];
      if (isStreamUrl(value)) add(value, ownLanguage, ownLabel);
    });

    Object.keys(obj).forEach((field) => {
      if (field === 'm3u8ByPlayer' || field === 'subtitles' || field === 'subtitlesByPlayer') return;
      const child = obj[field];
      if (field === 'episodes' && episode !== null && child && typeof child === 'object') {
        // Séries : `episodes` est un objet indexé par numéro, ou un tableau.
        if (Array.isArray(child)) {
          const match = child.find((item) => {
            const entry = item as Record<string, unknown> | null;
            return Number(entry?.episode ?? entry?.number ?? entry?.episode_number) === episode;
          });
          walk(match ?? child[episode - 1], ownLanguage, ownLabel, depth + 1);
        } else {
          walk((child as Record<string, unknown>)[String(episode)], ownLanguage, ownLabel, depth + 1);
        }
        return;
      }
      walk(child, languageOf(field) || ownLanguage, ownLabel, depth + 1);
    });
  };

  walk(data, null, '', 0);
  return found;
}

export function rankSources(sources: PlaybackSource[]): PlaybackSource[] {
  const rank = (source: PlaybackSource) =>
    LANGUAGE_RANK.indexOf(source.language) * 1000 +
    (source.kind === 'hls' ? 0 : 100) +
    Math.max(0, PROVIDER_RANK.indexOf(source.provider));
  return sources.slice().sort((a, b) => rank(a) - rank(b));
}

/**
 * Interroge toutes les routes en parallèle. `onUpdate` reçoit la liste classée
 * et l'état de chaque route à chaque réponse : le lecteur démarre dès la
 * première source sans attendre les routes lentes.
 */
export function loadSources(
  type: MediaType,
  id: number,
  season: number,
  episode: number,
  onUpdate: (sources: PlaybackSource[], routes: RouteStatus[], done: boolean) => void,
): () => void {
  let cancelled = false;
  const vip = isUserVip();
  const routes = routesFor(type, id, season, episode);
  const statuses: RouteStatus[] = routes.map((route) => ({ provider: route.provider, state: 'pending', count: 0 }));
  let all: PlaybackSource[] = [];
  let remaining = routes.length;

  routes.forEach((route, index) => {
    fetchRoute(route, vip)
      .then((data) => {
        const status = data && typeof data === 'object' ? (data as { __status?: number }).__status : undefined;
        const found = data && !status ? collect(data, route.provider, type === 'tv' ? episode : null) : [];
        statuses[index] = {
          provider: route.provider,
          state: found.length ? 'ok' : 'empty',
          count: found.length,
          // 0 (embed) : l'API a répondu avec des liens, mais aucun flux
          // directement lisible (extraction serveur non faite).
          detail: status
            ? String(status)
            : !data
              ? 'attente'
              : !found.length && /https?:\/\//.test(JSON.stringify(data))
                ? 'embed'
                : undefined,
        };
        all = all.concat(found.filter((source) => !all.some((other) => other.url === source.url)));
      })
      .catch((error: unknown) => {
        statuses[index] = {
          provider: route.provider,
          state: 'error',
          count: 0,
          detail: error instanceof Error ? error.message : String(error),
        };
      })
      .then(() => {
        remaining -= 1;
        if (!cancelled) onUpdate(rankSources(all), statuses.slice(), remaining === 0);
      });
  });

  return () => {
    cancelled = true;
  };
}
