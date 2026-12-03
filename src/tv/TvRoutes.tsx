/**
 * Écrans de l'interface TV (appli webOS). Ils remplacent l'accueil, les fiches
 * et la recherche du site ; le lecteur (`/watch/...`), les réglages et la
 * connexion restent ceux du site. Le style (`tv.css`) est chargé par `main.tsx`.
 */
import React, { lazy, Suspense } from 'react';
import { Route, useParams } from 'react-router-dom';

const TvHome = /* @__PURE__ */ lazy(() => import('./TvHome'));
const TvBrowse = /* @__PURE__ */ lazy(() => import('./TvBrowse'));
const TvDetails = /* @__PURE__ */ lazy(() => import('./TvDetails'));
const TvSearch = /* @__PURE__ */ lazy(() => import('./TvSearch'));
const TvMyList = /* @__PURE__ */ lazy(() => import('./TvMyList'));

/** Chemins du site remplacés par un écran TV (non montés depuis le registre). */
export const TV_UI_REPLACED_PATHS = new Set(['/movie/:id', '/tv/:id', '/search']);

const screen = (node: React.ReactNode) => <Suspense fallback={null}>{node}</Suspense>;

export function renderTvRoutes(): React.ReactNode[] {
  return [
    <Route key="tv-home" path="/" element={screen(<TvHome />)} />,
    <Route key="tv-browse" path="/tv-browse/:type" element={screen(<TvBrowse />)} />,
    <Route key="tv-list" path="/tv-list" element={screen(<TvMyList />)} />,
    <Route key="tv-search" path="/search" element={screen(<TvSearch />)} />,
    // `key` sur l'écran : une fiche ouverte depuis une autre repart de zéro.
    <Route key="tv-movie" path="/movie/:id" element={screen(<KeyedDetails type="movie" />)} />,
    <Route key="tv-tv" path="/tv/:id" element={screen(<KeyedDetails type="tv" />)} />,
  ];
}

const KeyedDetails: React.FC<{ type: 'movie' | 'tv' }> = ({ type }) => {
  const { id } = useParams();
  return <TvDetails key={`${type}-${id}`} type={type} />;
};
