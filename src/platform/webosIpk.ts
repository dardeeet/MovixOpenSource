/**
 * Appli LG webOS empaquetée (`npm run build:webos`).
 *
 * Le site y est chargé depuis file:// : un chemin absolu comme `/movix.png`
 * pointerait vers la racine du système de fichiers de la TV, et `/api/...`
 * vers rien du tout. Ce module, installé avant le premier render, réécrit
 * ces chemins à la volée :
 * - fichiers de `public/` : dossier de l'appli (à côté d'index.html) ;
 * - dossiers trop lourds pour l'ipk (voir `webos/scripts/package.mjs`) et
 *   requêtes réseau relatives (fetch, XHR) : site public `VITE_SITE_URL` ;
 * - requêtes vers la Main API : service local de l'appli (voir plus bas) ;
 * - liens `<a href="/...">` : route du HashRouter (`#/...`).
 *
 * Hors build webOS, `IS_WEBOS_IPK` vaut `false` et le module n'est pas appelé.
 */

export const IS_WEBOS_IPK = import.meta.env.MODE === 'webos';

/** Dossiers de `public/` laissés hors du paquet et servis par le site. */
export const WEBOS_REMOTE_PUBLIC_DIRS = ['avatars', 'videos'];

const isRootPath = (value: unknown): value is string =>
  typeof value === 'string' && value.charAt(0) === '/' && value.charAt(1) !== '/';

function siteOrigin(): string {
  const raw = String(import.meta.env.VITE_SITE_URL || '').trim();
  try {
    return new URL(raw.indexOf('://') >= 0 ? raw : `https://${raw}`).origin;
  } catch {
    return '';
  }
}

/** Service JS de l'appli (webos/service) : relais HTTP local vers la Main API. */
const RELAY_ORIGIN = 'http://127.0.0.1:52781';
const RELAY_SERVICE = 'com.movix.tv.service';
let relayUp = false;

/**
 * Passent par le service tous les hôtes Movix :
 * - la Main API répond 404 à toute requête dont l'Origin n'est pas un
 *   domaine Movix (API/Mainapi/middleware/security.js), et une page file://
 *   envoie toujours le sien ; le service relaie sans Origin ;
 * - les FAI bloquent ces domaines par DNS ; le service résout en DNS sécurisé
 *   et suit le domaine actuel (relais vidéo proxiesembed compris).
 * Mêmes hôtes que `isAllowedHost` de webos/service/index.js.
 */
const MOVIX_HOST = /(^|\.)movix\.[a-z]+$|(^|\.)(nakios\.site|cinezo\.(site|online)|filmib\.cc|vovu\.tv)$/i;

function isMainApiUrl(url: string): boolean {
  if (!relayUp || url.indexOf(RELAY_ORIGIN) === 0) return false;
  try {
    const parsed = new URL(url, window.location.href);
    return /^https?:$/.test(parsed.protocol) && MOVIX_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Domaine actuel de Movix, trouvé par le service (rentry puis address.json,
 * comme app-tv). Le build vise `*.movix.men` : une URL Movix qui ne passe
 * pas par le relais suit ce domaine.
 */
const CANONICAL_DOMAIN = 'movix.men';
let currentDomain: string | null = null;

function onCurrentDomain(url: string): string {
  if (!currentDomain || currentDomain === CANONICAL_DOMAIN || url.indexOf(`.${CANONICAL_DOMAIN}`) < 0) return url;
  try {
    const parsed = new URL(url);
    const suffix = `.${CANONICAL_DOMAIN}`;
    if (parsed.hostname.slice(-suffix.length) !== suffix) return url;
    parsed.hostname = parsed.hostname.slice(0, -suffix.length) + '.' + currentDomain;
    return parsed.href;
  } catch {
    return url;
  }
}

async function loadDomain(): Promise<void> {
  try {
    const response = await fetch(`${RELAY_ORIGIN}/domain`);
    const data = (await response.json()) as { domain?: string };
    if (data && typeof data.domain === 'string' && /^[a-z0-9.-]+$/i.test(data.domain)) currentDomain = data.domain;
  } catch {
    /* domaine inconnu : URL du build */
  }
}

const toRelay = (url: string) => `${RELAY_ORIGIN}/fetch?url=${encodeURIComponent(url)}`;

type LunaBridge = { call: (uri: string, params: string) => void; onservicecallback?: (message: string) => void };

/** Démarre le service par le bus Luna et garde l'abonnement ouvert (TV). */
function startServiceOverLuna(): void {
  const w = window as unknown as {
    PalmServiceBridge?: new () => LunaBridge;
    WebOSServiceBridge?: new () => LunaBridge;
    __movixLunaBridge?: LunaBridge;
  };
  const Bridge = w.WebOSServiceBridge || w.PalmServiceBridge;
  if (!Bridge) return;
  try {
    const bridge = new Bridge();
    bridge.onservicecallback = () => undefined;
    bridge.call(`luna://${RELAY_SERVICE}/keepAlive`, JSON.stringify({ subscribe: true }));
    // Référence gardée : un pont collecté fermerait l'abonnement.
    w.__movixLunaBridge = bridge;
  } catch {
    /* bus indisponible : le service peut tourner autrement (simulateur) */
  }
}

async function pingRelay(): Promise<boolean> {
  try {
    const response = await Promise.race([
      fetch(`${RELAY_ORIGIN}/ping`),
      new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 800)),
    ]);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Résolue quand on sait si le relais répond (au plus ~4 s). `main.tsx`
 * l'attend avant le premier rendu : axios passe par XHR, dont l'URL doit être
 * réécrite de façon synchrone, donc l'état du relais doit être connu avant.
 */
export const webosRelayReady: Promise<boolean> = IS_WEBOS_IPK
  ? (async () => {
      startServiceOverLuna();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (await pingRelay()) {
          relayUp = true;
          // Sans attendre : les appels API passent par le relais, qui attend
          // lui-même le domaine ; seules les URL vidéo directes en ont besoin.
          void loadDomain();
          return true;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 600));
      }
      return false;
    })()
  : Promise.resolve(false);

export const isWebosRelayUp = () => relayUp;

export function installWebosIpkPaths(): void {
  if (typeof window === 'undefined') return;

  const localBase = new URL('./', window.location.href).href;
  const remote = siteOrigin();
  const remotePrefixes = WEBOS_REMOTE_PUBLIC_DIRS.map((dir) => `/${dir}/`);

  const toAsset = (value: string): string => {
    if (!isRootPath(value)) return isMainApiUrl(value) ? toRelay(value) : onCurrentDomain(value);
    if (remote && remotePrefixes.some((prefix) => value.indexOf(prefix) === 0)) {
      return isMainApiUrl(remote + value) ? toRelay(remote + value) : remote + value;
    }
    return localBase + value.slice(1);
  };
  const toNetwork = (value: string): string => {
    const absolute = isRootPath(value) && remote ? remote + value : value;
    return isMainApiUrl(absolute) ? toRelay(absolute) : onCurrentDomain(absolute);
  };
  const toRoute = (value: string): string => (isRootPath(value) ? `#${value}` : value);

  const rewriteAttribute = (element: Element, name: string, value: string): string => {
    const attr = name.toLowerCase();
    if (attr === 'href') return element.tagName === 'A' ? toRoute(value) : toAsset(value);
    if (attr === 'src' || attr === 'poster') return toAsset(value);
    return value;
  };

  const nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function setAttribute(name: string, value: string) {
    return nativeSetAttribute.call(
      this,
      name,
      typeof value === 'string' ? rewriteAttribute(this, name, value) : value,
    );
  };

  // Affectations directes (`img.src = '/x.png'`, `new Image()`).
  const patchProperty = (proto: object | undefined, prop: string, rewrite: (v: string) => string) => {
    if (!proto) return;
    const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
    if (!descriptor || !descriptor.set || !descriptor.get) return;
    const { get, set } = descriptor;
    Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get,
      set(value: unknown) {
        set.call(this, typeof value === 'string' ? rewrite(value) : value);
      },
    });
  };
  patchProperty(window.HTMLImageElement?.prototype, 'src', toAsset);
  patchProperty(window.HTMLMediaElement?.prototype, 'src', toAsset);
  patchProperty(window.HTMLSourceElement?.prototype, 'src', toAsset);
  patchProperty(window.HTMLScriptElement?.prototype, 'src', toAsset);
  patchProperty(window.HTMLVideoElement?.prototype, 'poster', toAsset);
  patchProperty(window.HTMLLinkElement?.prototype, 'href', toAsset);
  patchProperty(window.HTMLAnchorElement?.prototype, 'href', toRoute);

  // Requêtes réseau relatives : vers le site public.
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function fetch(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === 'string') return nativeFetch.call(window, toNetwork(input), init);
      if (typeof URL !== 'undefined' && input instanceof URL) return nativeFetch.call(window, toNetwork(input.href), init);
      return nativeFetch.call(window, input, init);
    } as typeof window.fetch;
  }
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function open(this: XMLHttpRequest, _method: string, url: string | URL) {
    // eslint-disable-next-line prefer-rest-params
    const args = Array.prototype.slice.call(arguments) as Parameters<typeof nativeOpen>;
    args[1] = typeof url === 'string' ? toNetwork(url) : (url && typeof (url as URL).href === 'string' ? toNetwork((url as URL).href) : url);
    return nativeOpen.apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;
}

/**
 * Clé VIP fournie au build (`VITE_WEBOS_VIP_KEY`, secret du workflow) : posée
 * comme si elle avait été saisie dans le formulaire VIP, mais seulement si
 * aucune clé n'est déjà enregistrée. Le serveur la vérifie ensuite comme
 * d'habitude (`utils/vipUtils.ts`) et la retire si elle n'est plus valide.
 *
 * Attention : la clé est lisible par quiconque ouvre le paquet .ipk.
 */
function seedBuildVipKey(): void {
  // `import.meta.env.MODE` testé ici même : hors build webOS, Vite élimine la
  // branche et la clé n'entre jamais dans le bundle du site.
  if (import.meta.env.MODE !== 'webos') return;
  const key = String(import.meta.env.VITE_WEBOS_VIP_KEY || '').trim();
  if (!key) return;
  try {
    if (window.localStorage.getItem('access_code')) return;
    window.localStorage.setItem('access_code', key);
    window.localStorage.setItem('access_code_expires', 'never');
    window.localStorage.setItem('is_vip', 'true');
    if (!window.localStorage.getItem('guest_uuid')) {
      window.localStorage.setItem('guest_uuid', `vip_${Math.random().toString(36).slice(2, 15)}`);
    }
  } catch {
    /* stockage indisponible : l'appli reste utilisable sans VIP */
  }
}

// Importé en premier par `main.tsx` : actif avant tout autre module.
if (IS_WEBOS_IPK) {
  installWebosIpkPaths();
  seedBuildVipKey();
}
