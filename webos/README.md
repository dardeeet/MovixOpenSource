# Appli LG webOS

Paquet `.ipk` pour les téléviseurs LG (webOS). Il embarque le frontend Movix complet : l'appli ne dépend pas du domaine du site pour démarrer, mais doit être reconstruite à chaque mise à jour du frontend.

## Construire

| Étape | Commande |
| --- | --- |
| Frontend en mode webOS (vers `dist-webos/`) | `npm run build:webos` |
| Assemblage et paquet (vers `webos/build/*.ipk`) | `npm run package:webos` |

`build:webos` lit les mêmes variables `VITE_*` que le site (voir `.env.example`). `package:webos` demande `ares-package` (`npm install -g @webos-tools/cli`). Avec `--no-package`, il s'arrête au dossier `webos/build/app/`.

Le workflow GitHub **LG webOS (.ipk)** fait les deux étapes et publie le `.ipk` en artefact. Il vise par défaut l'instance publique de Movix ; seul le secret `VITE_TMDB_API_KEY` est attendu. Un secret `VITE_*` du même nom remplace une valeur par défaut.

| Variable | Rôle |
| --- | --- |
| `WEBOS_APP_ID` | Identifiant de l'appli (`com.movix.tv` par défaut) |
| `WEBOS_APP_VERSION` | Version `x.y.z` (sinon celle d'`appinfo.json`) |
| `VITE_WEBOS_VIP_KEY` | Clé VIP posée au premier lancement (secret `MOVIX_VIP_KEY` du workflow). Elle est lisible dans le `.ipk` : ne pas diffuser un paquet qui la contient |

## Installer et tester

| Cible | Outil |
| --- | --- |
| Sans TV | [webOS TV Simulator](https://webostv.developer.lge.com/develop/tools/simulator-introduction) : démarrer le service (bouton *Service*, artefact `movix-webos-service`), puis lancer le dossier de l'appli (artefact `movix-webos-app`) |
| TV LG | Appli *Developer Mode*, puis `ares-setup-device` et `ares-install` ; ou Homebrew Channel |

## Fonctionnement

| Fichier | Rôle |
| --- | --- |
| `vite.config.ts` (mode `webos`) | Chemins relatifs, bundle legacy seul, pas de service worker |
| `src/platform/webosIpk.ts` | Réécrit à l'exécution les chemins absolus (`/…`) : fichiers locaux, site public ou route |
| `src/tv/` | Interface TV (barre latérale, accueil, catalogues, fiches, recherche, Ma liste) ; réglages et connexion restent ceux du site |
| `src/tv/player/` | Lecteur TV (hls.js, télécommande) ; sources directes de la Main API, résolues par le serveur pour les comptes VIP |
| `src/App.tsx` | `HashRouter` et écrans TV dans l'appli (routes en `#/…`) |
| `webos/appinfo.json`, `webos/assets/` | Métadonnées et icônes de l'appli |
| `webos/service/` | Service JS (Node) : relais HTTP local vers la Main API, qui refuse l'`Origin` d'une page `file://` |
| `webos/scripts/package.mjs` | Assemblage de l'appli et du service, puis appel d'`ares-package` |

Les avatars et vidéos de `public/` ne sont pas embarqués : ils sont chargés depuis `VITE_SITE_URL`. Les appels API partent d'une page locale (`file://`) : l'API doit accepter ces requêtes CORS.

Sans extension ni userscript, l'appli n'extrait pas les lecteurs embed : elle ne lit que les flux que le serveur rend directement lisibles (VIP surtout).
