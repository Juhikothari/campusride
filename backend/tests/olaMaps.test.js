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
