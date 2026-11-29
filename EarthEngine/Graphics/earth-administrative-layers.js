/* LIVE // EARTH — offline-capable country/state border and name layers.
 * Data: Natural Earth 1:10m cultural vectors (Admin 0 and Admin 1).
 * Linework and label points are independent overlays parented to the Earth group.
 */
(() => {
  "use strict";
  const VERSION = "1.0.0";
  const CACHE_NAME = "live-earth-boundaries-natural-earth-10m-v1";
  const SOURCES = Object.freeze({
    countries: "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_boundary_lines_land.geojson",
    states: "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces_lines.geojson",
    countryNames: "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_label_points.geojson",
    stateNames: "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_label_points.geojson"
  });
  const EARTH_RADIUS = 1;
  const COUNTRY_LINE_RADIUS = 1.004;
  const STATE_LINE_RADIUS = 1.006;
  const COUNTRY_LABEL_RADIUS = 1.019;
  const STATE_LABEL_RADIUS = 1.022;

  function normalizeName(properties) {
    const candidates = [
      properties?.name, properties?.name_en, properties?.name_long,
      properties?.nameascii, properties?.name_alt, properties?.admin
    ];
    return String(candidates.find(value => typeof value === "string" && value.trim()) || "").trim();
  }

  async function cachedJson(url) {
    const cache = await caches.open(CACHE_NAME);
    const request = new Request(url, { mode: "cors", credentials: "omit" });
    const cached = await cache.match(request);
    if (cached) {
      try { return await cached.json(); } catch (_) { await cache.delete(request); }
    }
    const response = await fetch(request, { cache: "no-store" });
    if (!response.ok || response.type === "opaque") throw new Error(`Boundary data unavailable (${response.status}).`);
    const copy = response.clone();
    const data = await response.json();
    // Cache only a successfully parsed GeoJSON document for offline reuse.
    await cache.put(request, copy);
    return data;
  }

  function coordinatesOf(geometry, visit) {
    if (!geometry) return;
    const walk = coords => {
      if (!Array.isArray(coords)) return;
      if (coords.length >= 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
        visit(coords[0], coords[1]);
        return;
      }
      for (const item of coords) walk(item);
    };
    if (geometry.type === "GeometryCollection") {
      for (const child of geometry.geometries || []) coordinatesOf(child, visit);
    } else walk(geometry.coordinates);
  }

  function collectLineRuns(geometry, output) {
    if (!geometry) return;
    const add = coords => {
      if (!Array.isArray(coords) || coords.length < 2) return;
      output.push(coords);
    };
    if (geometry.type === "LineString") add(geometry.coordinates);
    else if (geometry.type === "MultiLineString") {
      for (const line of geometry.coordinates || []) add(line);
    } else if (geometry.type === "GeometryCollection") {
      for (const child of geometry.geometries || []) collectLineRuns(child, output);
    }
  }

  function toVector(THREE, longitude, latitude, radius) {
    const lat = THREE.MathUtils.degToRad(Math.max(-90, Math.min(90, latitude)));
    const lon = THREE.MathUtils.degToRad((((longitude + 180) % 360) + 360) % 360 - 180);
    const cosLat = Math.cos(lat);
    // Match the shared Engine's geographic convention: lon=0 faces +Z.
    return new THREE.Vector3(-radius * cosLat * Math.sin(lon), radius * Math.sin(lat), radius * cosLat * Math.cos(lon));
  }

  function createLineLayer(THREE, geojson, name, radius, color, opacity, renderOrder) {
    const positions = [];
    for (const feature of geojson?.features || []) {
      const runs = [];
      collectLineRuns(feature.geometry, runs);
      for (const run of runs) {
        let previous = null;
        for (const coordinate of run) {
          const current = toVector(THREE, Number(coordinate[0]), Number(coordinate[1]), radius);
          if (previous) positions.push(previous.x, previous.y, previous.z, current.x, current.y, current.z);
          previous = current;
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color, transparent: true, opacity, depthTest: true, depthWrite: false,
      blending: THREE.NormalBlending
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.name = name;
    lines.renderOrder = renderOrder;
    lines.frustumCulled = false;
    return lines;
  }

  function createLabel(THREE, feature, radius, kind) {
    const name = normalizeName(feature?.properties);
    const coords = feature?.geometry?.coordinates;
    if (!name || !Array.isArray(coords) || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) return null;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return null;
    const fontSize = kind === "country" ? 30 : 22;
    context.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    const width = Math.ceil(context.measureText(name).width) + 24;
    canvas.width = Math.min(512, Math.max(96, width));
    canvas.height = kind === "country" ? 48 : 38;
    context.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.strokeStyle = "rgba(2, 8, 18, 0.92)";
    context.lineWidth = kind === "country" ? 6 : 5;
    context.fillStyle = kind === "country" ? "rgba(245,250,255,0.96)" : "rgba(216,232,248,0.90)";
    context.strokeText(name, canvas.width / 2, canvas.height / 2);
    context.fillText(name, canvas.width / 2, canvas.height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const material = new THREE.SpriteMaterial({
      map: texture, transparent: true, depthTest: true, depthWrite: false,
      sizeAttenuation: true, opacity: kind === "country" ? 0.94 : 0.86
    });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(toVector(THREE, Number(coords[0]), Number(coords[1]), radius));
    const scale = kind === "country" ? 0.105 : 0.075;
    const aspect = canvas.width / canvas.height;
    sprite.scale.set(scale * aspect, scale, 1);
    sprite.name = `${kind}-label:${name}`;
    sprite.userData = { liveEarthBoundaryLabel: true, labelKind: kind, label: name };
    return sprite;
  }

  function createLabelLayer(THREE, geojson, radius, kind) {
    const group = new THREE.Group();
    group.name = kind === "country" ? "liveEarthCountryNames" : "liveEarthStateNames";
    let count = 0;
    for (const feature of geojson?.features || []) {
      const sprite = createLabel(THREE, feature, radius, kind);
      if (sprite) { group.add(sprite); count++; }
    }
    group.userData = { liveEarthBoundaryLayer: true, labelKind: kind, labelCount: count };
    return group;
  }

  async function create(options = {}) {
    const THREE = options.THREE;
    const earthGroup = options.earthGroup;
    if (!THREE || !earthGroup) throw new TypeError("Boundary layers require the shared Three.js namespace and Earth group.");
    const [countryLines, stateLines, countryNames, stateNames] = await Promise.all([
      cachedJson(SOURCES.countries), cachedJson(SOURCES.states),
      cachedJson(SOURCES.countryNames), cachedJson(SOURCES.stateNames)
    ]);
    const group = new THREE.Group();
    group.name = "liveEarthAdministrativeBoundaries";
    const countryBorder = createLineLayer(THREE, countryLines, "liveEarthCountryBorders", COUNTRY_LINE_RADIUS, 0x9dc9e8, 0.66, 5);
    const stateBorder = createLineLayer(THREE, stateLines, "liveEarthStateBorders", STATE_LINE_RADIUS, 0x82a9c9, 0.42, 6);
    const countryLabelLayer = createLabelLayer(THREE, countryNames, COUNTRY_LABEL_RADIUS, "country");
    const stateLabelLayer = createLabelLayer(THREE, stateNames, STATE_LABEL_RADIUS, "state");
    group.add(countryBorder, stateBorder, countryLabelLayer, stateLabelLayer);
    earthGroup.add(group);

    let disposed = false;
    function update(cameraDistance) {
      if (disposed) return;
      const stateVisible = Number.isFinite(cameraDistance) && cameraDistance < 3.9;
      stateBorder.visible = stateVisible;
      stateLabelLayer.visible = stateVisible;
      countryLabelLayer.visible = !stateVisible || cameraDistance > 2.5;
    }
    update(options.cameraDistance?.() ?? Infinity);

    return Object.freeze({
      group,
      stats: Object.freeze({
        countryLineFeatures: countryLines.features?.length || 0,
        stateLineFeatures: stateLines.features?.length || 0,
        countryLabels: countryLabelLayer.userData.labelCount,
        stateLabels: stateLabelLayer.userData.labelCount
      }),
      update,
      dispose() {
        if (disposed) return;
        disposed = true;
        group.removeFromParent();
        group.traverse(object => {
          if (object.geometry) object.geometry.dispose();
          if (object.material) {
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of materials) {
              material.map?.dispose();
              material.dispose();
            }
          }
        });
      }
    });
  }

  window.LiveEarthAdministrativeLayers = Object.freeze({ version: VERSION, create, sources: SOURCES });
  window.dispatchEvent?.(new CustomEvent("live-earth-administrative-layers-ready", { detail: { version: VERSION } }));
})();
