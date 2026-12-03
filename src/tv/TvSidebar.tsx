import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Clapperboard, Home, Plus, Search, Settings, Tv2 } from 'lucide-react';

const ITEMS = [
  { path: '/search', icon: Search, label: 'tvui.nav.search' },
  { path: '/', icon: Home, label: 'tvui.nav.home' },
  { path: '/tv-browse/movie', icon: Clapperboard, label: 'tvui.nav.movies' },
  { path: '/tv-browse/tv', icon: Tv2, label: 'tvui.nav.series' },
  { path: '/tv-list', icon: Plus, label: 'tvui.nav.myList' },
] as const;

/** Barre d'icônes à gauche, comme l'appli Android TV. */
const TvSidebar: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const renderItem = (path: string, Icon: typeof Home, label: string) => {
    const active = path === '/' ? pathname === '/' : pathname.indexOf(path) === 0;
    return (
      <button
        key={path}
        type="button"
        className={`tvui-nav-item${active ? ' is-active' : ''}`}
        onClick={() => navigate(path)}
        aria-label={t(label)}
        aria-current={active ? 'page' : undefined}
      >
        <Icon size={34} strokeWidth={1.8} />
        <span className="tvui-nav-label">{t(label)}</span>
      </button>
    );
  };

  return (
    <nav className="tvui-sidebar">
      <div className="tvui-logo" aria-hidden>M</div>
      <div className="tvui-nav-items">
        {ITEMS.map((item) => renderItem(item.path, item.icon, item.label))}
      </div>
      <div className="tvui-nav-bottom">{renderItem('/settings', Settings, 'tvui.nav.settings')}</div>
    </nav>
  );
};

export default TvSidebar;
