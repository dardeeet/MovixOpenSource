import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { detailsPath, tmdbImage, type TvTitle } from './data';

export const titleKey = (title: Pick<TvTitle, 'id' | 'type'>, extra = '') => `${title.type}-${title.id}${extra}`;

interface CardProps {
  title: TvTitle;
  rowKey: string;
  first?: boolean;
  onFocusTitle?: (title: TvTitle) => void;
  onSelect?: (title: TvTitle) => void;
}

/** Affiche portrait (catalogues, résultats). */
export const PosterCard: React.FC<CardProps> = ({ title, rowKey, first, onFocusTitle, onSelect }) => {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="tvui-card tvui-poster"
      data-tvkey={`${rowKey}:${titleKey(title)}`}
      data-tvfirst={first ? '' : undefined}
      onFocus={() => onFocusTitle?.(title)}
      onClick={() => (onSelect ? onSelect(title) : navigate(detailsPath(title)))}
      aria-label={title.title}
    >
      {title.poster ? (
        <img src={tmdbImage(title.poster, 'w342')} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="tvui-card-fallback">{title.title}</span>
      )}
    </button>
  );
};

/** Carte paysage avec barre d'avancement (« Reprendre »). */
export const WideCard: React.FC<CardProps & { subtitle?: string }> = ({ title, rowKey, first, subtitle, onFocusTitle, onSelect }) => {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="tvui-card tvui-wide"
      data-tvkey={`${rowKey}:${titleKey(title)}`}
      data-tvfirst={first ? '' : undefined}
      onFocus={() => onFocusTitle?.(title)}
      onClick={() => (onSelect ? onSelect(title) : navigate(detailsPath(title)))}
      aria-label={title.title}
    >
      <span className="tvui-wide-image">
        {title.backdrop || title.poster ? (
          <img src={tmdbImage(title.backdrop || title.poster, 'w780')} alt="" loading="lazy" decoding="async" />
        ) : null}
        {typeof title.progress === 'number' && title.progress > 0 ? (
          <span className="tvui-progress"><span style={{ width: `${title.progress}%` }} /></span>
        ) : null}
      </span>
      <span className="tvui-wide-title">{title.title}</span>
      {subtitle ? <span className="tvui-wide-subtitle">{subtitle}</span> : null}
    </button>
  );
};

/** Rangée horizontale ; la navigation aux flèches la fait défiler. */
export const Rail: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <section className="tvui-rail">
    <h2 className="tvui-rail-title">{label}</h2>
    <div className="tvui-rail-track">{children}</div>
  </section>
);

/** « S2 É3, il reste 42 min » / « Il reste 1 h 12 ». */
export function useResumeSubtitle() {
  const { t } = useTranslation();
  return (title: TvTitle): string => {
    const parts: string[] = [];
    if (title.type === 'tv' && title.season && title.episode) {
      parts.push(t('tvui.episodeShort', { season: title.season, episode: title.episode }));
    }
    if (typeof title.remainingMinutes === 'number' && title.remainingMinutes > 0) {
      const hours = Math.floor(title.remainingMinutes / 60);
      const minutes = title.remainingMinutes % 60;
      const duration = hours > 0 ? `${hours} h ${String(minutes).padStart(2, '0')}` : `${minutes} min`;
      parts.push(t('tvui.remaining', { duration }));
    }
    const text = parts.join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
}

/** Ligne de métadonnées : note, année, genres. */
export const MetaLine: React.FC<{ items: Array<string | null | undefined>; rating?: number | null }> = ({ items, rating }) => (
  <div className="tvui-meta">
    {rating ? (
      <span className="tvui-meta-item tvui-rating">
        <Star size={22} fill="currentColor" strokeWidth={0} />
        {rating.toFixed(1).replace('.', ',')}
      </span>
    ) : null}
    {items.filter(Boolean).map((item) => (
      <span className="tvui-meta-item" key={item as string}>{item}</span>
    ))}
  </div>
);

/** Fond plein écran (backdrop assombri), partagé par l'accueil et les fiches. */
export const Backdrop: React.FC<{ path: string | null | undefined }> = ({ path }) => (
  <div className="tvui-backdrop" aria-hidden>
    {path ? <img key={path} src={tmdbImage(path, 'w1280')} alt="" /> : null}
    <div className="tvui-backdrop-shade" />
  </div>
);
