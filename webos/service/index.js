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

var PORT = 52781;
var MAX_REDIRECTS = 5;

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

function forward(target, method, headers, body, res, redirects) {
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
    headers: headers
  }, function (upstream) {
    var status = upstream.statusCode || 502;
    if (status >= 300 && status < 400 && upstream.headers.location && redirects < MAX_REDIRECTS) {
      upstream.resume();
      var next = urlLib.resolve(target, upstream.headers.location);
      forward(next, status === 303 ? 'GET' : method, headers, status === 303 ? null : body, res, redirects + 1);
      return;
    }
    var out = {};
    ['content-type', 'cache-control', 'etag', 'last-modified', 'content-encoding'].forEach(function (name) {
      if (upstream.headers[name]) out[name] = upstream.headers[name];
    });
    res.writeHead(status, corsHeaders(out));
    upstream.pipe(res);
  });
  request.setTimeout(40000, function () {
    request.abort();
  });
  request.on('error', function (error) {
    if (!res.headersSent) sendJson(res, 502, { error: String(error && error.message || error) });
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
    sendJson(res, 200, { ok: true, service: 'com.movix.tv.service' });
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
    forward(String(parsed.query.url), req.method, headers, Buffer.concat(chunks), res, 0);
  });
});

server.on('error', function (error) {
  /* Port déjà pris : une autre instance du service tourne, elle suffit. */
  console.error('[movix-service] ' + (error && error.message));
});
server.listen(PORT, '127.0.0.1');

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
