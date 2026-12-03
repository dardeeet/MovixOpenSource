/**
 * Appli LG webOS empaquetée (`npm run build:webos`).
 *
 * Le site y est chargé depuis file:// : un chemin absolu comme `/movix.png`
 * pointerait vers la racine du système de fichiers de la TV, et `/api/...`
 * vers rien du tout. Ce module, installé avant le premier render, réécrit
 * ces chemins à la volée :
 * - fichiers de `public/` : dossier de l'appli (à côté d'index.html) ;
 * - dossiers trop lourds pour l'ipk (voir `webos/scripts/package.mjs`) et
 *   requêtes réseau (fetch, XHR) : site public `VITE_SITE_URL` ;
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

export function installWebosIpkPaths(): void {
  if (typeof window === 'undefined') return;

  const localBase = new URL('./', window.location.href).href;
  const remote = siteOrigin();
  const remotePrefixes = WEBOS_REMOTE_PUBLIC_DIRS.map((dir) => `/${dir}/`);

  const toAsset = (value: string): string => {
    if (!isRootPath(value)) return value;
    if (remote && remotePrefixes.some((prefix) => value.indexOf(prefix) === 0)) {
      return remote + value;
    }
    return localBase + value.slice(1);
  };
  const toNetwork = (value: string): string =>
    isRootPath(value) && remote ? remote + value : value;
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
      return nativeFetch.call(window, typeof input === 'string' ? toNetwork(input) : input, init);
    } as typeof window.fetch;
  }
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function open(this: XMLHttpRequest, _method: string, url: string | URL) {
    // eslint-disable-next-line prefer-rest-params
    const args = Array.prototype.slice.call(arguments) as Parameters<typeof nativeOpen>;
    args[1] = typeof url === 'string' ? toNetwork(url) : url;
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
