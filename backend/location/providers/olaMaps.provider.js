// backend/location/providers/olaMaps.provider.js
// Modular server-side Ola Maps REST client (Autocomplete, Geocode, Reverse Geocode,
// Places Search, Directions, Distance Matrix, Snap to Road).
// All credentials (OLA_MAPS_API_KEY / OAuth client credentials) remain strictly server-side.
// Tile/Style note: Ola Maps MapLibre vector styles (styles/default-light-standard/style.json)
// require appending api_key; until a credential-free proxy or explicit key model is enabled,
// mobile clients continue using HOGO_MAP_STYLE (OpenFreeMap) inside MapLibre GL.

const OLA_BASE_URL = (process.env.OLA_MAPS_BASE_URL || 'https://api.olamaps.io').replace(/\/$/, '');
const OLA_DEFAULT_TOKEN_URL = 'https://api.olamaps.io/auth/v1/token';
const OLA_TOKEN_URL = (process.env.OLA_MAPS_TOKEN_URL || OLA_DEFAULT_TOKEN_URL).trim();

const DEFAULT_TIMEOUT_MS = 5500;
const MAX_DIRECTIONS_WAYPOINTS = 25;
const MAX_DISTANCE_MATRIX_PAIRS = 50;
const MAX_DISTANCE_MATRIX_DIM = 10;

let cachedOAuthToken = null;
let cachedOAuthExpiresAt = 0;
let cachedOAuthKey = null;

function getCredentials(overrides = {}) {
  const apiKey = (overrides.apiKey ?? process.env.OLA_MAPS_API_KEY ?? '').trim();
  const clientId = (overrides.clientId ?? process.env.OLA_MAPS_CLIENT_ID ?? '').trim();
  const clientSecret = (overrides.clientSecret ?? process.env.OLA_MAPS_CLIENT_SECRET ?? '').trim();
  return { apiKey, clientId, clientSecret };
}

function isConfigured(overrides = {}) {
  const { apiKey, clientId, clientSecret } = getCredentials(overrides);
  return Boolean(apiKey || (clientId && clientSecret));
}

function isValidCoord(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Decodes Google/OSRM encoded polyline string (precision 1e5 or 1e6) into GeoJSON [lng, lat] pairs.
 */
function decodePolyline(encoded, precision = 5) {
  if (!encoded || typeof encoded !== 'string') return [];
  const factor = Math.pow(10, precision);
  const coords = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b;
    do {
      if (index >= encoded.length) return coords;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return coords;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    const finalLat = Number((lat / factor).toFixed(6));
    const finalLng = Number((lng / factor).toFixed(6));
    if (isValidCoord(finalLat, finalLng)) {
      coords.push([finalLng, finalLat]); // GeoJSON [lng, lat]
    }
  }
  return coords;
}

function stripHtmlTags(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function buildNormalizedFeature({ name, displayName, lat, lng, category, source, placeId }) {
  const cleanLat = Number(Number(lat).toFixed(6));
  const cleanLng = Number(Number(lng).toFixed(6));
  const label = (name || displayName?.split(',')[0] || 'Selected Location').trim();
  const display_name = (displayName || label).trim();

  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [cleanLng, cleanLat],
    },
    properties: {
      label,
      display_name,
      category: category || null,
      place_id: placeId || null,
      source,
      attribution: '© Ola Maps',
    },
    label,
    display_name,
    lat: cleanLat,
    lng: cleanLng,
    placeId: placeId || null,
  };
}

async function resolveAuth({ apiKey, clientId, clientSecret, tokenUrl, fetchImpl = fetch } = {}) {
  if (apiKey) {
    return { mode: 'api_key', apiKey };
  }
  if (!clientId || !clientSecret) {
    return null;
  }
  const effectiveTokenUrl = (tokenUrl || process.env.OLA_MAPS_TOKEN_URL || OLA_DEFAULT_TOKEN_URL).trim();
  const cacheIdentity = `${effectiveTokenUrl}|${clientId}`;
  if (cachedOAuthToken && cachedOAuthKey === cacheIdentity && Date.now() < cachedOAuthExpiresAt) {
    return { mode: 'oauth', token: cachedOAuthToken };
  }
  cachedOAuthToken = null;
  cachedOAuthExpiresAt = 0;
  cachedOAuthKey = null;

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'openid',
    client_id: clientId,
    client_secret: clientSecret,
  });
  const resp = await fetchImpl(effectiveTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const err = new Error(`Ola OAuth token request failed with HTTP ${resp.status}`);
    err.status = resp.status;
    err.category = resp.status === 401 || resp.status === 403 ? 'auth_error' : 'provider_error';
    throw err;
  }
  const tokenJson = await resp.json();
  if (!tokenJson?.access_token) {
    const err = new Error('Ola OAuth token response missing access_token');
    err.status = 502;
    err.category = 'provider_error';
    throw err;
  }
  const ttlSec = Math.max(60, Number(tokenJson.expires_in) || 1800);
  cachedOAuthToken = tokenJson.access_token;
  cachedOAuthKey = cacheIdentity;
  cachedOAuthExpiresAt = Date.now() + (ttlSec - 45) * 1000;
  return { mode: 'oauth', token: cachedOAuthToken };
}

function classifyHttpError(status, message) {
  const err = new Error(message || `Ola Maps API error (HTTP ${status})`);
  err.status = status;
  if (status === 401 || status === 403) err.category = 'auth_error';
  else if (status === 429) err.category = 'rate_limited';
  else if (status >= 400 && status < 500) err.category = 'invalid_request';
  else err.category = 'provider_error';
  return err;
}

async function olaRequest(endpointPath, { method = 'GET', query = {}, body = null, options = {} } = {}) {
  const creds = getCredentials(options);
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const authInfo = await resolveAuth({ ...creds, tokenUrl: options.tokenUrl, fetchImpl });
  if (!authInfo) {
    return null;
  }

  const baseUrl = (options.baseUrl || OLA_BASE_URL).replace(/\/$/, '');
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') {
      params.set(k, String(v));
    }
  }
  if (authInfo.mode === 'api_key') {
    params.set('api_key', authInfo.apiKey);
  }

  const headers = {
    Accept: 'application/json',
    'X-Request-Id': `hogo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  };
  if (authInfo.mode === 'oauth') {
    headers.Authorization = `Bearer ${authInfo.token}`;
  }
  if (body && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
  }

  const url = `${baseUrl}${endpointPath}?${params.toString()}`;
  const resp = await fetchImpl(url, {
    method,
    headers,
    ...(body && method !== 'GET' ? { body: JSON.stringify(body) } : {}),
    signal: options.signal || AbortSignal.timeout(timeoutMs),
  });

  const text = await resp.text().catch(() => '');
  if (!resp.ok) {
    throw classifyHttpError(resp.status, `Ola Maps ${endpointPath} failed (${resp.status})`);
  }
  if (!text || text.trim().startsWith('<')) {
    throw classifyHttpError(502, `Ola Maps ${endpointPath} returned non-JSON payload`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw classifyHttpError(502, `Ola Maps ${endpointPath} returned invalid JSON`);
  }
}

/**
 * 1. Autocomplete API (/places/v1/autocomplete)
 */
async function autocomplete({ query, lat, lng, radius = 50000, strictBounds = false } = {}, options = {}) {
  const input = typeof query === 'string' ? query.trim() : '';
  if (input.length < 2) return [];
  if (!isConfigured(options) && !options.apiKey && !options.clientId) return null;

  const queryParams = {
    input,
    radius,
  };
  if (isValidCoord(lat, lng)) {
    queryParams.location = `${lat},${lng}`;
    if (strictBounds) queryParams.strictbounds = 'true';
  }

  const data = await olaRequest('/places/v1/autocomplete', { query: queryParams, options });
  if (!data) return null;

  const list = Array.isArray(data.predictions) ? data.predictions : [];
  return list
    .map((item) => {
      const loc = item?.geometry?.location || {};
      const itemLat = Number(loc.lat);
      const itemLng = Number(loc.lng);
      if (!isValidCoord(itemLat, itemLng)) return null;
      const mainText = item?.structured_formatting?.main_text;
      const secondaryText = item?.structured_formatting?.secondary_text;
      const displayName = item.description || [mainText, secondaryText].filter(Boolean).join(', ');
      return buildNormalizedFeature({
        name: mainText || item.description?.split(',')[0],
        displayName,
        lat: itemLat,
        lng: itemLng,
        category: Array.isArray(item.types) ? item.types[0] : null,
        placeId: item.place_id,
        source: 'ola-autocomplete',
      });
    })
    .filter(Boolean);
}

/**
 * 2. Forward Geocoding API (/places/v1/geocode)
 */
async function forwardGeocode({ address, bounds, language = 'en' } = {}, options = {}) {
  const addr = typeof address === 'string' ? address.trim() : '';
  if (addr.length < 2) return [];
  if (!isConfigured(options) && !options.apiKey && !options.clientId) return null;

  const data = await olaRequest('/places/v1/geocode', {
    query: { address: addr, language, ...(bounds ? { bounds } : {}) },
    options,
  });
  if (!data) return null;

  const list = Array.isArray(data.geocodingResults)
    ? data.geocodingResults
    : Array.isArray(data.results)
      ? data.results
      : [];

  return list
    .map((item) => {
      const loc = item?.geometry?.location || {};
      const itemLat = Number(loc.lat);
      const itemLng = Number(loc.lng);
      if (!isValidCoord(itemLat, itemLng)) return null;
      return buildNormalizedFeature({
        name: item.name || item.formatted_address?.split(',')[0],
        displayName: item.formatted_address || item.name,
        lat: itemLat,
        lng: itemLng,
        category: Array.isArray(item.types) ? item.types[0] : null,
        placeId: item.place_id,
        source: 'ola-geocode',
      });
    })
    .filter(Boolean);
}

/**
 * 3. Reverse Geocoding API (/places/v1/reverse-geocode)
 */
async function reverseGeocode({ lat, lng } = {}, options = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!isValidCoord(nLat, nLng)) {
    throw classifyHttpError(400, 'Invalid coordinates for reverse geocoding');
  }
  if (!isConfigured(options) && !options.apiKey && !options.clientId) return null;

  const data = await olaRequest('/places/v1/reverse-geocode', {
    query: { latlng: `${nLat},${nLng}` },
    options,
  });
  if (!data) return null;

  const first = Array.isArray(data.results) ? data.results[0] : null;
  if (!first?.formatted_address) return null;

  return buildNormalizedFeature({
    name: first.name || first.formatted_address.split(',')[0],
    displayName: first.formatted_address,
    lat: nLat,
    lng: nLng,
    category: Array.isArray(first.types) ? first.types[0] : null,
    placeId: first.place_id,
    source: 'ola-reverse',
  });
}

/**
 * 4. Places Search API (/places/v1/nearbysearch & /places/v1/textsearch)
 */
async function placesSearch({ query = '', lat, lng, radius = 5000, types = '' } = {}, options = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!isValidCoord(nLat, nLng)) {
    throw classifyHttpError(400, 'Valid lat/lng coordinates required for Places search');
  }
  if (!isConfigured(options) && !options.apiKey && !options.clientId) return null;

  const cleanQuery = typeof query === 'string' ? query.trim() : '';
  const useTextSearch = cleanQuery.length >= 2;
  const endpoint = useTextSearch ? '/places/v1/textsearch' : '/places/v1/nearbysearch';
  const queryParams = useTextSearch
    ? {
        input: cleanQuery,
        location: `${nLat},${nLng}`,
        radius,
        ...(types ? { types } : {}),
      }
    : {
        layers: 'venue',
        location: `${nLat},${nLng}`,
        radius,
        ...(types ? { types } : {}),
      };

  const data = await olaRequest(endpoint, { query: queryParams, options });
  if (!data) return null;

  const list = Array.isArray(data.predictions)
    ? data.predictions
    : Array.isArray(data.results)
      ? data.results
      : [];

  return list
    .map((item) => {
      const loc = item?.geometry?.location || {};
      const itemLat = Number(loc.lat);
      const itemLng = Number(loc.lng);
      if (!isValidCoord(itemLat, itemLng)) return null;
      const name = item.name || item?.structured_formatting?.main_text || item.description?.split(',')[0];
      const displayName = item.formatted_address || item.description || item.vicinity || name;
      return buildNormalizedFeature({
        name,
        displayName,
        lat: itemLat,
        lng: itemLng,
        category: Array.isArray(item.types) ? item.types[0] : item.type || null,
        placeId: item.place_id,
        source: 'ola-places',
      });
    })
    .filter(Boolean);
}

/**
 * 5. Directions API (POST /routing/v1/directions)
 */
async function directions({ origin, destination, waypoints = [], overview = 'full', steps = true } = {}, options = {}) {
  if (!origin || !destination || !isValidCoord(origin.lat, origin.lng) || !isValidCoord(destination.lat, destination.lng)) {
    throw classifyHttpError(400, 'Valid origin and destination coordinates are required');
  }

  let validatedWps = [];
  if (Array.isArray(waypoints) && waypoints.length > 0) {
    if (waypoints.length > MAX_DIRECTIONS_WAYPOINTS) {
      throw classifyHttpError(400, `Maximum ${MAX_DIRECTIONS_WAYPOINTS} waypoints allowed per Directions request`);
    }
    for (const w of waypoints) {
      if (!w || !isValidCoord(Number(w.lat), Number(w.lng))) {
        throw classifyHttpError(400, 'Every waypoint must contain valid lat and lng coordinates');
      }
      validatedWps.push({ lat: Number(w.lat), lng: Number(w.lng) });
    }
  } else if (waypoints !== undefined && waypoints !== null && !Array.isArray(waypoints)) {
    throw classifyHttpError(400, 'waypoints must be an array of coordinates');
  }

  if (!isConfigured(options) && !options.apiKey && !(options.clientId && options.clientSecret)) return null;

  const queryParams = {
    origin: `${origin.lat},${origin.lng}`,
    destination: `${destination.lat},${destination.lng}`,
    overview,
    steps: steps ? 'true' : 'false',
  };

  if (validatedWps.length > 0) {
    queryParams.waypoints = validatedWps.map((w) => `${w.lat},${w.lng}`).join('|');
  }

  const data = await olaRequest('/routing/v1/directions', {
    method: 'POST',
    query: queryParams,
    options,
  });
  if (!data) return null;

  const route = Array.isArray(data.routes) ? data.routes[0] : null;
  if (!route) return null;

  let lineCoords = [];
  if (Array.isArray(route.geometry?.coordinates) && route.geometry.coordinates.length > 1) {
    lineCoords = route.geometry.coordinates;
  } else {
    const encodedPoly =
      typeof route.overview_polyline === 'string'
        ? route.overview_polyline
        : route.overview_polyline?.points || '';
    if (encodedPoly) {
      lineCoords = decodePolyline(encodedPoly, 5);
    }
  }

  if (lineCoords.length < 2) {
    return null;
  }

  const legs = Array.isArray(route.legs) ? route.legs : [];
  const totalDistMeters = legs.length
    ? legs.reduce((acc, l) => acc + (Number(l?.distance?.value ?? l?.distance) || 0), 0)
    : Number(route.distance) || 0;
  const totalDurSec = legs.length
    ? legs.reduce((acc, l) => acc + (Number(l?.duration?.value ?? l?.duration) || 0), 0)
    : Number(route.duration) || 0;

  const rawSteps = legs.flatMap((l) => (Array.isArray(l?.steps) ? l.steps : []));
  const normalizedSteps = rawSteps.map((s) => ({
    instruction: stripHtmlTags(s.instructions || s.html_instructions || s.instruction || 'Continue'),
    icon: '➡️',
    type: s.maneuver || 'turn',
    distanceMeters: Math.round(Number(s?.distance?.value ?? s?.distance) || 0),
    durationSec: Math.round(Number(s?.duration?.value ?? s?.duration) || 0),
  }));

  const distKm = (totalDistMeters / 1000).toFixed(1);
  const durMin = Math.max(1, Math.ceil(totalDurSec / 60));

  return {
    routeAvailable: true,
    provider: 'ola-directions',
    geojson: {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: lineCoords,
      },
      properties: {
        distanceKm: distKm,
        durationMin: durMin,
        distanceMeters: Math.round(totalDistMeters),
        durationSeconds: Math.round(totalDurSec),
      },
    },
    coordinates: lineCoords.map(([lng, lat]) => ({ latitude: lat, longitude: lng })),
    distanceKm: distKm,
    durationMin: durMin,
    summary: `Route (${distKm} km, ~${durMin} min)`,
    steps: normalizedSteps,
  };
}

/**
 * 6. Distance Matrix API (GET /routing/v1/distanceMatrix)
 */
async function distanceMatrix({ origins = [], destinations = [], mode = 'driving' } = {}, options = {}) {
  if (!Array.isArray(origins) || !Array.isArray(destinations) || origins.length === 0 || destinations.length === 0) {
    throw classifyHttpError(400, 'At least one valid origin and destination coordinate pair is required');
  }

  const validOrigins = [];
  for (const o of origins) {
    if (!o || !isValidCoord(Number(o.lat), Number(o.lng))) {
      throw classifyHttpError(400, 'Every origin must contain valid lat and lng coordinates');
    }
    validOrigins.push({ lat: Number(o.lat), lng: Number(o.lng) });
  }

  const validDests = [];
  for (const d of destinations) {
    if (!d || !isValidCoord(Number(d.lat), Number(d.lng))) {
      throw classifyHttpError(400, 'Every destination must contain valid lat and lng coordinates');
    }
    validDests.push({ lat: Number(d.lat), lng: Number(d.lng) });
  }

  if (validOrigins.length * validDests.length > MAX_DISTANCE_MATRIX_PAIRS) {
    throw classifyHttpError(
      400,
      `Maximum ${MAX_DISTANCE_MATRIX_PAIRS} origin-destination pairs allowed per Distance Matrix request`
    );
  }
  if (validOrigins.length > MAX_DISTANCE_MATRIX_DIM || validDests.length > MAX_DISTANCE_MATRIX_DIM) {
    throw classifyHttpError(
      400,
      `Maximum ${MAX_DISTANCE_MATRIX_DIM} origins and ${MAX_DISTANCE_MATRIX_DIM} destinations allowed per Distance Matrix request`
    );
  }

  if (!isConfigured(options) && !options.apiKey && !(options.clientId && options.clientSecret)) return null;

  const data = await olaRequest('/routing/v1/distanceMatrix', {
    query: {
      origins: validOrigins.map((o) => `${o.lat},${o.lng}`).join('|'),
      destinations: validDests.map((d) => `${d.lat},${d.lng}`).join('|'),
      mode,
    },
    options,
  });
  if (!data || !Array.isArray(data.rows)) return null;

  const rows = data.rows.map((row) =>
    (Array.isArray(row?.elements) ? row.elements : []).map((el) => {
      const distMeters = Number(el?.distance?.value ?? el?.distance ?? 0);
      const durSec = Number(el?.duration?.value ?? el?.duration ?? 0);
      return {
        status: el?.status || 'OK',
        distanceMeters: Math.round(distMeters),
        distanceKm: Number((distMeters / 1000).toFixed(2)),
        durationSeconds: Math.round(durSec),
        durationMin: Math.ceil(durSec / 60),
      };
    })
  );

  return {
    provider: 'ola-distance-matrix',
    origins: validOrigins,
    destinations: validDests,
    rows,
  };
}

/**
 * 7. Snap to Road API (GET /routing/v1/snapToRoad)
 */
async function snapToRoad({ points = [], enhancePath = false } = {}, options = {}) {
  const validPoints = points.filter((p) => p && isValidCoord(p.lat, p.lng));
  if (validPoints.length < 2) {
    throw classifyHttpError(400, 'At least 2 valid coordinate points are required to snap to road');
  }
  if (!isConfigured(options) && !options.apiKey && !options.clientId) return null;

  const data = await olaRequest('/routing/v1/snapToRoad', {
    query: {
      points: validPoints.map((p) => `${p.lat},${p.lng}`).join('|'),
      enhancePath: enhancePath ? 'true' : 'false',
    },
    options,
  });
  if (!data) return null;

  const rawPoints = Array.isArray(data.snapped_points)
    ? data.snapped_points
    : Array.isArray(data.snappedPoints)
      ? data.snappedPoints
      : [];

  const snappedPoints = rawPoints
    .map((pt) => {
      const loc = pt?.location || pt;
      const lat = Number(loc?.lat ?? loc?.latitude);
      const lng = Number(loc?.lng ?? loc?.longitude);
      if (!isValidCoord(lat, lng)) return null;
      return {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        originalIndex: pt.originalIndex ?? pt.original_index ?? null,
        placeId: pt.placeId ?? pt.place_id ?? null,
      };
    })
    .filter(Boolean);

  if (!snappedPoints.length) return null;

  return {
    snappedAvailable: true,
    provider: 'ola-snap-to-road',
    snappedPoints,
    geojson: {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: snappedPoints.map((p) => [p.lng, p.lat]),
      },
      properties: {
        count: snappedPoints.length,
        source: 'ola-snap-to-road',
      },
    },
  };
}

function resetOAuthCacheForTesting() {
  cachedOAuthToken = null;
  cachedOAuthExpiresAt = 0;
  cachedOAuthKey = null;
}

module.exports = {
  OLA_DEFAULT_TOKEN_URL,
  OLA_TOKEN_URL,
  MAX_DIRECTIONS_WAYPOINTS,
  MAX_DISTANCE_MATRIX_PAIRS,
  MAX_DISTANCE_MATRIX_DIM,
  isConfigured,
  isValidCoord,
  decodePolyline,
  autocomplete,
  forwardGeocode,
  reverseGeocode,
  placesSearch,
  directions,
  distanceMatrix,
  snapToRoad,
  resetOAuthCacheForTesting,
};
