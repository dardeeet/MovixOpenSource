import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PosterCard, titleKey } from './components';
import { readWatchlist } from './data';
import { useInitialFocus } from './focus';

/** « Ma liste » : films et séries ajoutés, les plus récents d'abord. */
const TvMyList: React.FC = () => {
  const { t } = useTranslation();
  const [titles] = useState(readWatchlist);
  const root = useRef<HTMLDivElement>(null);
  useInitialFocus(true, root);

  return (
    <div className="tvui-screen tvui-list" ref={root}>
      <div className="tvui-scroll">
        <h1 className="tvui-page-title">{t('tvui.nav.myList')}</h1>
        {titles.length === 0 ? <div className="tvui-loading">{t('tvui.myListEmpty')}</div> : null}
        <div className="tvui-grid">
          {titles.map((title) => <PosterCard key={titleKey(title)} title={title} rowKey="mylist" />)}
        </div>
      </div>
    </div>
  );
};

export default TvMyList;
