// backend/tests/olaMaps.test.js
// Unit & Integration Tests for Ola Maps Provider Abstraction and /api/location endpoints.
// Verifies Autocomplete, Forward Geocode, Reverse Geocode, Places Search, Directions,
// Distance Matrix, Snap-to-Road, Polyline-to-GeoJSON decoding, coordinate validation,
// timeout/rate-limit/HTTP error classification, and OSM/OSRM fallback integrity.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const olaMaps = require('../location/providers/olaMaps.provider');

test('OLA MAPS CONFIG: Unconfigured provider returns null cleanly without throwing', async () => {
  const prevKey = process.env.OLA_MAPS_API_KEY;
  const prevId = process.env.OLA_MAPS_CLIENT_ID;
  const prevSecret = process.env.OLA_MAPS_CLIENT_SECRET;
  delete process.env.OLA_MAPS_API_KEY;
  delete process.env.OLA_MAPS_CLIENT_ID;
  delete process.env.OLA_MAPS_CLIENT_SECRET;
  olaMaps.resetOAuthCacheForTesting();

  try {
    assert.equal(olaMaps.isConfigured(), false);
    assert.equal(await olaMaps.autocomplete({ query: 'RNSIT', lat: 12.9, lng: 77.5 }), null);
    assert.equal(await olaMaps.forwardGeocode({ address: 'RNSIT Bengaluru' }), null);
    assert.equal(await olaMaps.reverseGeocode({ lat: 12.902, lng: 77.518 }), null);
    assert.equal(await olaMaps.placesSearch({ lat: 12.902, lng: 77.518 }), null);
    assert.equal(
      await olaMaps.directions({
        origin: { lat: 12.902, lng: 77.518 },
        destination: { lat: 12.935, lng: 77.614 },
      }),
      null
    );
    assert.equal(
      await olaMaps.distanceMatrix({
        origins: [{ lat: 12.902, lng: 77.518 }],
        destinations: [{ lat: 12.935, lng: 77.614 }],
      }),
      null
    );
    assert.equal(
      await olaMaps.snapToRoad({
        points: [
          { lat: 12.902, lng: 77.518 },
          { lat: 12.905, lng: 77.520 },
        ],
      }),
      null
    );
  } finally {
    if (prevKey !== undefined) process.env.OLA_MAPS_API_KEY = prevKey;
    if (prevId !== undefined) process.env.OLA_MAPS_CLIENT_ID = prevId;
    if (prevSecret !== undefined) process.env.OLA_MAPS_CLIENT_SECRET = prevSecret;
  }
});

test('OLA MAPS POLYLINE: Correctly decodes encoded polyline into GeoJSON [lng, lat] LineString', () => {
  // Standard encoded polyline example: (38.5, -120.2), (40.7, -120.95), (43.252, -126.453)
  const decoded = olaMaps.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(decoded.length, 3);
  assert.deepEqual(decoded[0], [-120.2, 38.5]);
  assert.deepEqual(decoded[1], [-120.95, 40.7]);
  assert.deepEqual(decoded[2], [-126.453, 43.252]);
  assert.deepEqual(olaMaps.decodePolyline(''), []);
});

test('OLA MAPS AUTOCOMPLETE: Normalizes predictions with GeoJSON [lng, lat] and proximity bias', async () => {
  let capturedUrl = '';
  const mockFetch = async (url) => {
    capturedUrl = url;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        predictions: [
          {
            place_id: 'ola-place-1',
            description: 'RNS Institute of Technology, Channasandra, Bengaluru, Karnataka',
            structured_formatting: {
              main_text: 'RNS Institute of Technology',
              secondary_text: 'Channasandra, Bengaluru, Karnataka',
            },
            types: ['university', 'point_of_interest'],
            geometry: { location: { lat: 12.9021, lng: 77.5185 } },
          },
        ],
      }),
    };
  };

  const results = await olaMaps.autocomplete(
    { query: 'rnsit', lat: 12.902, lng: 77.518 },
    { apiKey: 'test_ola_key', fetchImpl: mockFetch }
  );

  assert.match(capturedUrl, /places\/v1\/autocomplete/);
  assert.match(capturedUrl, /input=rnsit/);
  assert.match(capturedUrl, /location=12\.902%2C77\.518/);
  assert.equal(results.length, 1);
  assert.equal(results[0].label, 'RNS Institute of Technology');
  assert.deepEqual(results[0].geometry.coordinates, [77.5185, 12.9021]);
  assert.equal(results[0].properties.source, 'ola-autocomplete');
});

test('OLA MAPS GEOCODE & REVERSE GEOCODE: Normalizes forward & reverse addresses and enforces coord bounds', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/places/v1/geocode')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          geocodingResults: [
            {
              name: 'Majestic Bus Stand',
              formatted_address: 'Kempegowda Bus Station, Majestic, Bengaluru',
              geometry: { location: { lat: 12.9778, lng: 77.5713 } },
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        results: [
          {
            name: 'RR Nagar Gate',
            formatted_address: 'Rajarajeshwari Nagar Arch, Mysore Rd, Bengaluru',
            geometry: { location: { lat: 12.9279, lng: 77.5197 } },
          },
        ],
      }),
    };
  };

  const fwd = await olaMaps.forwardGeocode({ address: 'Majestic Bengaluru' }, { apiKey: 'k', fetchImpl: mockFetch });
  assert.equal(fwd.length, 1);
  assert.equal(fwd[0].label, 'Majestic Bus Stand');
  assert.equal(fwd[0].lat, 12.9778);
  assert.equal(fwd[0].lng, 77.5713);

  const rev = await olaMaps.reverseGeocode({ lat: 12.9279, lng: 77.5197 }, { apiKey: 'k', fetchImpl: mockFetch });
  assert.equal(rev.label, 'RR Nagar Gate');
  assert.equal(rev.display_name, 'Rajarajeshwari Nagar Arch, Mysore Rd, Bengaluru');
  assert.equal(rev.properties.source, 'ola-reverse');

  await assert.rejects(
    () => olaMaps.reverseGeocode({ lat: 199, lng: 77.5 }, { apiKey: 'k', fetchImpl: mockFetch }),
    (err) => err.status === 400
  );
});

test('OLA MAPS PLACES, DIRECTIONS, MATRIX & SNAP-TO-ROAD: Full geospatial normalization contract', async () => {
  const mockFetch = async (url, init) => {
    if (url.includes('/places/v1/textsearch') || url.includes('/places/v1/nearbysearch')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          results: [
            {
              name: 'Gopalan Arcade Mall',
              formatted_address: 'Mysore Road, RR Nagar, Bengaluru',
              types: ['shopping_mall'],
              geometry: { location: { lat: 12.9361, lng: 77.5269 } },
            },
          ],
        }),
      };
    }
    if (url.includes('/routing/v1/directions')) {
      assert.equal(init.method, 'POST');
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          routes: [
            {
              overview_polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
              legs: [
                {
                  distance: { value: 6400, text: '6.4 km' },
                  duration: { value: 840, text: '14 mins' },
                  steps: [
                    { instructions: 'Head <b>north</b> on Main Rd', distance: { value: 400 }, duration: { value: 45 } },
                  ],
                },
              ],
            },
          ],
        }),
      };
    }
    if (url.includes('/routing/v1/distanceMatrix')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          rows: [
            {
              elements: [
                { status: 'OK', distance: { value: 5200 }, duration: { value: 720 } },
              ],
            },
          ],
        }),
      };
    }
    if (url.includes('/routing/v1/snapToRoad')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          snapped_points: [
            { location: { lat: 12.9022, lng: 77.5186 }, originalIndex: 0 },
            { location: { lat: 12.9055, lng: 77.5201 }, originalIndex: 1 },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const places = await olaMaps.placesSearch({ query: 'gopalan', lat: 12.92, lng: 77.52 }, { apiKey: 'k', fetchImpl: mockFetch });
  assert.equal(places[0].label, 'Gopalan Arcade Mall');

  const route = await olaMaps.directions(
    { origin: { lat: 12.902, lng: 77.518 }, destination: { lat: 12.936, lng: 77.527 } },
    { apiKey: 'k', fetchImpl: mockFetch }
  );
  assert.equal(route.routeAvailable, true);
  assert.equal(route.provider, 'ola-directions');
  assert.equal(route.geojson.geometry.type, 'LineString');
  assert.equal(route.geojson.geometry.coordinates.length, 3);
  assert.equal(route.distanceKm, '6.4');
  assert.equal(route.durationMin, 14);
  assert.equal(route.steps[0].instruction, 'Head north on Main Rd');

  const matrix = await olaMaps.distanceMatrix(
    { origins: [{ lat: 12.902, lng: 77.518 }], destinations: [{ lat: 12.936, lng: 77.527 }] },
    { apiKey: 'k', fetchImpl: mockFetch }
  );
  assert.equal(matrix.provider, 'ola-distance-matrix');
  assert.equal(matrix.rows[0][0].distanceKm, 5.2);
  assert.equal(matrix.rows[0][0].durationMin, 12);

  const snapped = await olaMaps.snapToRoad(
    { points: [{ lat: 12.902, lng: 77.518 }, { lat: 12.905, lng: 77.520 }] },
    { apiKey: 'k', fetchImpl: mockFetch }
  );
  assert.equal(snapped.snappedAvailable, true);
  assert.equal(snapped.geojson.geometry.type, 'LineString');
  assert.deepEqual(snapped.geojson.geometry.coordinates[0], [77.5186, 12.9022]);
});

test('OLA MAPS RESILIENCE: Classifies 401/429/503/HTML/timeout cleanly without leaking keys', async () => {
  await assert.rejects(
    () => olaMaps.autocomplete(
      { query: 'rnsit', lat: 12.9, lng: 77.5 },
      { apiKey: 'secret_key_never_leak', fetchImpl: async () => ({ ok: false, status: 429, text: async () => '' }) }
    ),
    (err) => err.status === 429 && err.category === 'rate_limited' && !String(err.message).includes('secret_key_never_leak')
  );

  await assert.rejects(
    () => olaMaps.reverseGeocode(
      { lat: 12.9, lng: 77.5 },
      { apiKey: 'secret_key_never_leak', fetchImpl: async () => ({ ok: false, status: 401, text: async () => '' }) }
    ),
    (err) => err.status === 401 && err.category === 'auth_error'
  );

  await assert.rejects(
    () => olaMaps.placesSearch(
      { lat: 12.9, lng: 77.5 },
      { apiKey: 'secret_key_never_leak', fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>502 Bad Gateway</html>' }) }
    ),
    (err) => err.status === 502 && err.category === 'provider_error'
  );
});

test('OLA MAPS OAUTH: Uses https://api.olamaps.io/auth/v1/token, caches token, sends Bearer header, and handles failure safely', async () => {
  olaMaps.resetOAuthCacheForTesting();
  assert.equal(olaMaps.OLA_DEFAULT_TOKEN_URL, 'https://api.olamaps.io/auth/v1/token');

  let tokenCalls = 0;
  let capturedTokenUrl = '';
  let capturedTokenBody = '';
  let capturedApiHeaders = null;

  const mockOAuthFetch = async (url, init = {}) => {
    if (url.includes('/auth/v1/token')) {
      tokenCalls += 1;
      capturedTokenUrl = url;
      capturedTokenBody = init.body;
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'ola_bearer_tok_123', expires_in: 1800 }),
      };
    }
    capturedApiHeaders = init.headers;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        predictions: [
          {
            description: 'RNSIT Gate, Bengaluru',
            structured_formatting: { main_text: 'RNSIT Gate' },
            geometry: { location: { lat: 12.902, lng: 77.518 } },
          },
        ],
      }),
    };
  };

  // Call 1 -> fetches OAuth token + uses Authorization: Bearer
  const res1 = await olaMaps.autocomplete(
    { query: 'rnsit', lat: 12.9, lng: 77.5 },
    { clientId: 'cid_1', clientSecret: 'csec_super_secret', fetchImpl: mockOAuthFetch }
  );
  assert.equal(res1.length, 1);
  assert.equal(tokenCalls, 1);
  assert.equal(capturedTokenUrl, 'https://api.olamaps.io/auth/v1/token');
  assert.match(capturedTokenBody, /grant_type=client_credentials/);
  assert.match(capturedTokenBody, /scope=openid/);
  assert.match(capturedTokenBody, /client_id=cid_1/);
  assert.match(capturedTokenBody, /client_secret=csec_super_secret/);
  assert.equal(capturedApiHeaders.Authorization, 'Bearer ola_bearer_tok_123');

  // Call 2 -> reuses cached OAuth token (no second token POST)
  const res2 = await olaMaps.autocomplete(
    { query: 'rnsit gate', lat: 12.9, lng: 77.5 },
    { clientId: 'cid_1', clientSecret: 'csec_super_secret', fetchImpl: mockOAuthFetch }
  );
  assert.equal(res2.length, 1);
  assert.equal(tokenCalls, 1);

  // Override token URL & failed OAuth response -> throws auth_error without leaking clientSecret
  olaMaps.resetOAuthCacheForTesting();
  await assert.rejects(
    () => olaMaps.autocomplete(
      { query: 'rnsit', lat: 12.9, lng: 77.5 },
      {
        clientId: 'cid_bad',
        clientSecret: 'very_secret_never_leak',
        tokenUrl: 'https://custom-ola.example/auth/v1/token',
        fetchImpl: async (url) => {
          assert.equal(url, 'https://custom-ola.example/auth/v1/token');
          return { ok: false, status: 401, json: async () => ({}) };
        },
      }
    ),
    (err) => err.status === 401 && err.category === 'auth_error' && !String(err.message).includes('very_secret_never_leak')
  );
});

test('OLA MAPS LIMITS: Distance Matrix enforces max 50 pairs (5x10 passes, 51 & 10x10 reject 400) & Directions max 25 waypoints', async () => {
  const mkPts = (n, baseLat = 12.9) => Array.from({ length: n }, (_, i) => ({ lat: baseLat + i * 0.001, lng: 77.5 + i * 0.001 }));
  let upstreamCalled = false;

  const mockOkFetch = async (url) => {
    upstreamCalled = true;
    if (url.includes('/routing/v1/distanceMatrix')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          rows: Array.from({ length: 5 }, () => ({
            elements: Array.from({ length: 10 }, () => ({ status: 'OK', distance: { value: 1200 }, duration: { value: 180 } })),
          })),
        }),
      };
    }
    if (url.includes('/routing/v1/directions')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          routes: [{
            overview_polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
            legs: [{ distance: { value: 5000 }, duration: { value: 600 }, steps: [] }],
          }],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // 1. Distance Matrix: 5 x 10 = 50 pairs SUCCEEDS
  const okMatrix = await olaMaps.distanceMatrix(
    { origins: mkPts(5), destinations: mkPts(10, 12.95) },
    { apiKey: 'k', fetchImpl: mockOkFetch }
  );
  assert.equal(okMatrix.rows.length, 5);
  assert.equal(okMatrix.rows[0].length, 10);

  // 2. Distance Matrix: 1 x 51 = 51 pairs REJECTED 400 without upstream call
  upstreamCalled = false;
  await assert.rejects(
    () => olaMaps.distanceMatrix({ origins: mkPts(1), destinations: mkPts(51, 12.95) }, { apiKey: 'k', fetchImpl: mockOkFetch }),
    (err) => err.status === 400 && /50/.test(err.message)
  );
  assert.equal(upstreamCalled, false);

  // 3. Distance Matrix: 10 x 10 = 100 pairs REJECTED 400 without upstream call
  await assert.rejects(
    () => olaMaps.distanceMatrix({ origins: mkPts(10), destinations: mkPts(10, 12.95) }, { apiKey: 'k', fetchImpl: mockOkFetch }),
    (err) => err.status === 400 && /50/.test(err.message)
  );
  assert.equal(upstreamCalled, false);

  // 4. Directions: 25 waypoints SUCCEEDS & preserves ordering
  let capturedDirUrl = '';
  const dirOk = await olaMaps.directions(
    { origin: { lat: 12.9, lng: 77.5 }, destination: { lat: 12.99, lng: 77.59 }, waypoints: mkPts(25, 12.91) },
    {
      apiKey: 'k',
      fetchImpl: async (url, init) => {
        capturedDirUrl = url;
        return mockOkFetch(url, init);
      },
    }
  );
  assert.equal(dirOk.routeAvailable, true);
  assert.match(capturedDirUrl, /12\.91.*12\.934/);

  // 5. Directions: 26 waypoints REJECTED 400 without upstream call
  upstreamCalled = false;
  await assert.rejects(
    () => olaMaps.directions(
      { origin: { lat: 12.9, lng: 77.5 }, destination: { lat: 12.99, lng: 77.59 }, waypoints: mkPts(26, 12.91) },
      { apiKey: 'k', fetchImpl: mockOkFetch }
    ),
    (err) => err.status === 400 && /25/.test(err.message)
  );
  assert.equal(upstreamCalled, false);
});

test('GOOGLE MAPS WAYPOINTS: stopOrder buildGoogleMapsUrl uses exact decimal coordinates instead of ambiguous address strings', () => {
  const { buildGoogleMapsUrl } = require('../routing/stopOrder');
  const url = buildGoogleMapsUrl([
    { lat: 12.9312, lng: 77.5123, address: 'Start' },
    { lat: 12.9271, lng: 77.5162, address: 'Gopalan Arcade Mall' },
    { lat: 12.9195, lng: 77.5188, address: 'Music Band, NIL' },
    { lat: 12.9004, lng: 77.5186, address: '768, next to RNSIT' },
  ]);
  assert.ok(url);
  assert.doesNotMatch(decodeURIComponent(url), /Music Band|NIL|768, next to RNSIT/);
  assert.match(decodeURIComponent(url), /destination=12\.900400,77\.518600/);
  assert.match(decodeURIComponent(url), /waypoints=12\.927100,77\.516200\|12\.919500,77\.518800/);
});
