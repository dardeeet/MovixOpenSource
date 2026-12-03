/*
 * Service JS de l'appli Movix TV (webOS).
 *
 * L'appli tourne depuis file:// : le navigateur ajoute à chaque requête un
 * en-tête Origin que la Main API refuse (middleware/security.js). Ce service
 * relaie ces requêtes depuis Node, sans Origin ni Referer, comme l'appli
 * Android TV. Il écoute en HTTP sur 127.0.0.1 :
 *
 *   GET  /ping                      -> { ok: true }
 *   ANY  /fetch?url=<url>&h=<json>  -> réponse de <url>, en-têtes h ajoutés
 *
 * Sur la TV, l'appli le démarre par le bus Luna (méthode keepAlive, avec
 * abonnement pour qu'il reste actif). Dans le simulateur, il se lance avec
 * le bouton « Service ». ES5 uniquement : webOS 4 embarque un Node ancien.
 */
var http = require('http');
var https = require('https');
var urlLib = require('url');
var dns = require('dns');
var net = require('net');

/* url.parse reste utilisé : le Node des TV webOS anciennes n'a pas l'API URL. */
process.noDeprecation = true;

var PORT = 52781;
var MAX_REDIRECTS = 5;
var BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function log(line) {
  console.log('[movix-service] ' + line);
}

/*
 * DNS sécurisé (DNS-over-HTTPS, Cloudflare puis Google, joints par leur IP).
 * Les FAI bloquent les domaines Movix au niveau DNS : le DNS du système ne
 * les trouve pas, alors qu'un navigateur en DNS sécurisé (Brave, Chrome) y
 * arrive. Repli sur le DNS du système si les deux échouent.
 */
var DOH_SERVERS = [
  { ip: '1.1.1.1', path: '/dns-query?type=A&name=' },
  { ip: '8.8.8.8', path: '/resolve?type=A&name=' }
];
var dnsCache = {};

function dohResolve(hostname, index, callback) {
  if (index >= DOH_SERVERS.length) {
    callback(null);
    return;
  }
  var server = DOH_SERVERS[index];
  var done = false;
  function next(address) {
    if (done) return;
    done = true;
    if (address) callback(address);
    else dohResolve(hostname, index + 1, callback);
  }
  var request = https.request({
    hostname: server.ip,
    path: server.path + encodeURIComponent(hostname),
    method: 'GET',
    headers: { 'Accept': 'application/dns-json' }
  }, function (res) {
    var chunks = [];
    res.on('data', function (chunk) { chunks.push(chunk); });
    res.on('end', function () {
      var address = null;
      try {
        var answers = JSON.parse(Buffer.concat(chunks).toString('utf8')).Answer || [];
        for (var i = 0; i < answers.length; i += 1) {
          if (answers[i].type === 1 && net.isIPv4(answers[i].data)) {
            address = answers[i].data;
            break;
          }
        }
      } catch (error) {
        address = null;
      }
      next(address);
    });
    res.on('error', function () { next(null); });
  });
  request.setTimeout(4000, function () { request.abort(); next(null); });
  request.on('error', function () { next(null); });
  request.end();
}

/* Option `lookup` de http(s).request : signature de dns.lookup, y compris
   la forme `all: true` des Node récents. */
function secureLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  var all = !!(options && typeof options === 'object' && options.all);
  function reply(address) {
    if (all) callback(null, [{ address: address, family: 4 }]);
    else callback(null, address, 4);
  }
  if (net.isIP(hostname)) {
    reply(hostname);
    return;
  }
  var cached = dnsCache[hostname];
  if (cached && cached.expires > Date.now()) {
    reply(cached.address);
    return;
  }
  dohResolve(hostname, 0, function (address) {
    if (address) {
      dnsCache[hostname] = { address: address, expires: Date.now() + 10 * 60 * 1000 };
      reply(address);
      return;
    }
    dns.lookup(hostname, options, callback);
  });
}

/*
 * Domaine actuel de Movix, trouvé comme l'appli Android TV
 * (app-tv/.../data/net/ApiHost.kt) : rentry.co/movix donne un miroir, son
 * address.json la liste des domaines actifs. Les FAI bloquent les anciens
 * domaines par DNS : on garde le premier `api.<domaine>` qui répond en HTTPS
 * avec un certificat valide. L'appli est construite avec `*.movix.men`
 * (CANONICAL) ; ces hôtes sont envoyés vers le domaine trouvé.
 */
var CANONICAL = 'movix.men';
var FALLBACK_DOMAINS = ['movix.miami', 'movix.dog', 'movix.luxe', 'movix.college', 'movix.men', 'movix.fun', 'movix.cash'];
var RESOLVER_HOSTS = ['movix.online'];
var currentDomain = null;
var resolving = null;

function getText(target, timeoutMs, callback) {
  var done = false;
  function finish(error, body) {
    if (done) return;
    done = true;
    callback(error, body);
  }
  var parsed = urlLib.parse(target);
  var lib = parsed.protocol === 'http:' ? http : https;
  var request = lib.request({
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
    path: parsed.path,
    method: 'GET',
    lookup: secureLookup,
    headers: { 'User-Agent': BROWSER_UA, 'Accept': '*/*', 'Cache-Control': 'no-cache' }
  }, function (res) {
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.resume();
      finish(new Error('HTTP ' + res.statusCode));
      return;
    }
    var chunks = [];
    res.on('data', function (chunk) { chunks.push(chunk); });
    res.on('end', function () { finish(null, Buffer.concat(chunks).toString('utf8')); });
    res.on('error', finish);
  });
  request.setTimeout(timeoutMs, function () { request.abort(); finish(new Error('timeout')); });
  request.on('error', finish);
  request.end();
}

/* Vrai si https://<host>/ répond, quel que soit le code (une page de blocage
   FAI n'a pas de certificat valide et échoue). */
function answers(host, callback) {
  var done = false;
  function finish(ok) {
    if (done) return;
    done = true;
    callback(ok);
  }
  var request = https.request({ hostname: host, path: '/', method: 'HEAD', lookup: secureLookup, headers: { 'User-Agent': BROWSER_UA } }, function (res) {
    res.resume();
    finish(true);
  });
  request.setTimeout(6000, function () {
    log(host + ' : délai dépassé');
    request.abort();
    finish(false);
  });
  request.on('error', function (error) {
    log(host + ' : ' + (error && (error.code || error.message)));
    finish(false);
  });
  request.end();
}

function hostOf(url) {
  try {
    var host = (urlLib.parse(url).hostname || '').toLowerCase();
    return host.indexOf('www.') === 0 ? host.slice(4) : host;
  } catch (error) {
    return '';
  }
}

function rentryMirror(callback) {
  getText('https://rentry.co/movix?_=' + Date.now(), 6000, function (error, html) {
    if (error || !html) {
      log('rentry injoignable : ' + (error && error.message));
      callback(null);
      return;
    }
    var article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
    var scope = article ? article[1] : html;
    var re = /href=["']https?:\/\/([^\/"'\s?#]+)/gi;
    var match;
    while ((match = re.exec(scope)) !== null) {
      var host = match[1].toLowerCase();
      if (!/rentry\.co$/.test(host) && host.indexOf('.') > 0) {
        callback(host);
        return;
      }
    }
    callback(null);
  });
}

function activeDomains(callback) {
  rentryMirror(function (mirror) {
    var mirrors = (mirror ? [mirror] : []).concat(RESOLVER_HOSTS);
    var index = 0;
    (function next() {
      if (index >= mirrors.length) {
        callback([]);
        return;
      }
      var host = mirrors[index++];
      getText('https://' + host + '/address.json?_=' + Date.now(), 6000, function (error, body) {
        var list = [];
        try {
          var root = JSON.parse(body);
          if (root.primary && root.primary.url) list.push(hostOf(root.primary.url));
          (root.active || []).forEach(function (entry) {
            if (entry && entry.url) list.push(hostOf(entry.url));
          });
        } catch (parseError) {
          list = [];
        }
        list = list.filter(Boolean);
        if (list.length) {
          log('domaines actifs (' + host + ') : ' + list.join(', '));
          callback(list);
        } else {
          next();
        }
      });
    })();
  });
}

/* Appelle callback(domaine) dès que le domaine est connu ; une seule
   recherche à la fois. `exclude` : domaine qui vient d'échouer. */
function withDomain(callback, exclude) {
  if (currentDomain && currentDomain !== exclude) {
    callback(currentDomain);
    return;
  }
  if (!resolving) {
    resolving = [];
    activeDomains(function (active) {
      var candidates = [];
      active.concat(FALLBACK_DOMAINS).forEach(function (domain) {
        if (candidates.indexOf(domain) < 0 && domain !== exclude) candidates.push(domain);
      });
      var index = 0;
      (function next() {
        if (index >= candidates.length) {
          currentDomain = CANONICAL;
          log('aucun domaine ne répond, repli sur ' + CANONICAL);
        } else {
          var domain = candidates[index++];
          answers('api.' + domain, function (ok) {
            if (!ok) {
              log('api.' + domain + ' ne répond pas');
              next();
              return;
            }
            currentDomain = domain;
            log('domaine utilisé : ' + domain);
            flush();
          });
          return;
        }
        flush();
      })();
    });
  }
  resolving.push(callback);

  function flush() {
    var waiting = resolving || [];
    resolving = null;
    waiting.forEach(function (fn) { fn(currentDomain); });
  }
}

/* `api.movix.men/x` -> `api.<domaine actuel>/x`. */
function onDomain(target, domain) {
  var parsed = urlLib.parse(target);
  var host = (parsed.hostname || '').toLowerCase();
  var suffix = '.' + CANONICAL;
  if (!domain || domain === CANONICAL || host.slice(-suffix.length) !== suffix) return target;
  parsed.host = null;
  parsed.hostname = host.slice(0, -suffix.length) + '.' + domain;
  return urlLib.format(parsed);
}

function isCanonical(target) {
  var host = (urlLib.parse(target).hostname || '').toLowerCase();
  return host.slice(-(CANONICAL.length + 1)) === '.' + CANONICAL;
}

/* Hôtes relayés : la Main API et ses miroirs. Le relais n'est pas un proxy
   ouvert, même sur 127.0.0.1. */
function isAllowedHost(hostname) {
  return /(^|\.)movix\.[a-z]+$/i.test(hostname) || /(^|\.)(nakios\.site|cinezo\.(site|online)|filmib\.cc|vovu\.tv)$/i.test(hostname);
}

function corsHeaders(extra, requestedHeaders) {
  /* Pas de joker dans Allow-Headers : Chromium 53 (webOS 4) ne le comprend
     pas, on renvoie la liste demandée. Allow-Private-Network : Chromium
     récent exige cet accord pour qu'une page joigne 127.0.0.1. */
  var headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': requestedHeaders || 'Content-Type, Authorization, x-access-key, x-profile-id',
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '600'
  };
  for (var key in extra) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) headers[key] = extra[key];
  }
  return headers;
}

function sendJson(res, status, body) {
  res.writeHead(status, corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
  res.end(JSON.stringify(body));
}

/* En-têtes transmis : ceux de la requête d'origine sauf ceux qui trahissent
   le navigateur (Origin, Referer, Sec-Fetch…), plus ceux du paramètre h. */
var DROPPED = /^(host|origin|referer|connection|content-length|accept-encoding|sec-|x-movix-|cookie)/i;

/*
 * Playlist HLS relayée : ses URL relatives visent désormais le relais, on
 * les rend absolues ; celles des domaines Movix repassent par le relais
 * (DNS bloqué côté TV), les autres CDN restent directs.
 */
function relayUrl(absolute) {
  var host = (urlLib.parse(absolute).hostname || '').toLowerCase();
  return isAllowedHost(host) ? 'http://127.0.0.1:' + PORT + '/fetch?url=' + encodeURIComponent(absolute) : absolute;
}

function rewritePlaylist(text, base) {
  if (text.indexOf('#EXTM3U') < 0) return text;
  return text.split(/\r?\n/).map(function (line) {
    var trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.charAt(0) === '#') {
      return line.replace(/URI="([^"]+)"/g, function (match, uri) {
        return 'URI="' + relayUrl(urlLib.resolve(base, uri)) + '"';
      });
    }
    return relayUrl(urlLib.resolve(base, trimmed));
  }).join('\n');
}

function forward(target, method, headers, body, res, redirects, onNetworkError) {
  var parsed = urlLib.parse(target);
  if (!parsed.hostname || !isAllowedHost(parsed.hostname)) {
    sendJson(res, 403, { error: 'host not allowed' });
    return;
  }
  var lib = parsed.protocol === 'http:' ? http : https;
  var request = lib.request({
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
    path: parsed.path,
    method: method,
    lookup: secureLookup,
    headers: headers
  }, function (upstream) {
    var status = upstream.statusCode || 502;
    if (status >= 300 && status < 400 && upstream.headers.location && redirects < MAX_REDIRECTS) {
      upstream.resume();
      var next = urlLib.resolve(target, upstream.headers.location);
      forward(next, status === 303 ? 'GET' : method, headers, status === 303 ? null : body, res, redirects + 1);
      return;
    }
    log(status + ' ' + method + ' ' + target);
    var out = {};
    var type = String(upstream.headers['content-type'] || '');
    var playlist = /mpegurl/i.test(type) || /\.m3u8?$/i.test(parsed.pathname || '');
    var copied = ['content-type', 'cache-control', 'etag', 'last-modified', 'content-encoding'];
    if (!playlist) copied = copied.concat(['content-length', 'content-range', 'accept-ranges']);
    copied.forEach(function (name) {
      if (upstream.headers[name]) out[name] = upstream.headers[name];
    });
    if (!playlist) {
      res.writeHead(status, corsHeaders(out));
      upstream.pipe(res);
      return;
    }
    var chunks = [];
    upstream.on('data', function (chunk) { chunks.push(chunk); });
    upstream.on('end', function () {
      delete out['content-encoding'];
      res.writeHead(status, corsHeaders(out));
      res.end(rewritePlaylist(Buffer.concat(chunks).toString('utf8'), target));
    });
    upstream.on('error', function () { res.end(); });
  });
  request.setTimeout(40000, function () {
    request.abort();
  });
  request.on('error', function (error) {
    var message = String(error && error.message || error);
    log('ERREUR ' + method + ' ' + target + ' : ' + message);
    if (onNetworkError && !res.headersSent) {
      onNetworkError(message);
      return;
    }
    if (!res.headersSent) sendJson(res, 502, { error: message });
    else res.end();
  });
  if (body && body.length) request.write(body);
  request.end();
}

var server = http.createServer(function (req, res) {
  var parsed = urlLib.parse(req.url, true);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders({}, req.headers['access-control-request-headers']));
    res.end();
    return;
  }
  if (parsed.pathname === '/ping') {
    sendJson(res, 200, { ok: true, service: 'com.movix.tv.service', domain: currentDomain });
    return;
  }
  if (parsed.pathname === '/domain') {
    withDomain(function (domain) {
      sendJson(res, 200, { domain: domain });
    });
    return;
  }
  if (parsed.pathname !== '/fetch' || !parsed.query.url) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  var headers = {};
  for (var name in req.headers) {
    if (Object.prototype.hasOwnProperty.call(req.headers, name) && !DROPPED.test(name)) headers[name] = req.headers[name];
  }
  if (!headers['user-agent']) headers['user-agent'] = BROWSER_UA;
  if (parsed.query.h) {
    try {
      var extra = JSON.parse(parsed.query.h);
      for (var key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) headers[key] = String(extra[key]);
      }
    } catch (error) {
      /* en-têtes illisibles : ignorés */
    }
  }

  var chunks = [];
  req.on('data', function (chunk) { chunks.push(chunk); });
  req.on('end', function () {
    var target = String(parsed.query.url);
    var body = Buffer.concat(chunks);
    if (!isCanonical(target)) {
      forward(target, req.method, headers, body, res, 0);
      return;
    }
    /* Hôte `*.movix.men` : domaine actuel, et un essai sur un autre domaine
       si celui-ci ne répond plus (DNS bloqué, certificat invalide…). */
    withDomain(function (domain) {
      forward(onDomain(target, domain), req.method, headers, body, res, 0, function () {
        currentDomain = null;
        withDomain(function (next) {
          forward(onDomain(target, next), req.method, headers, body, res, 0);
        }, domain);
      });
    });
  });
});

server.on('error', function (error) {
  /* Port déjà pris : une autre instance du service tourne, elle suffit. */
  console.error('[movix-service] ' + (error && error.message));
});
server.listen(PORT, '127.0.0.1', function () {
  log('relais prêt sur http://127.0.0.1:' + PORT);
});
withDomain(function () { /* recherche du domaine dès le démarrage */ });

/* Bus Luna (TV) : « keepAlive » démarre le service ; tant que l'appli garde
   l'abonnement, webOS ne l'arrête pas. Absent hors webOS (simulateur, tests). */
var Service = null;
try {
  Service = require('webos-service');
} catch (error) {
  Service = null;
}
if (Service) {
  var service = new Service('com.movix.tv.service');
  service.register('keepAlive', function (message) {
    message.respond({ returnValue: true, port: PORT, subscribed: !!message.isSubscription });
  }, function () {
    /* abonnement annulé : rien à libérer, le serveur HTTP reste partagé */
  });
}
