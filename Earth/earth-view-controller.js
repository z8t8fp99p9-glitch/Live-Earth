/* LIVE // EARTH — Minimal full-screen Earth View.
   Keeps the existing camera entrance, surface-anchored rotation and pinch zoom.
   The shared Earth Engine supplies the one standard Earth surface and lighting. */
(() => {
  "use strict";
  if (window.__liveEarthEarthRendererInstalled) return;

  const STYLE_ID = "le-independent-earth-view-style";
  const STAGE_ID = "le-ev-stage";
  const FOV = 34;
  const TARGET_DIAMETER = 1.34;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  // Earth View is deliberately a single full-screen canvas. App-level navigation
  // remains owned by the shared Sky View host and the primary Orb system.
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    #le-sky-view .le-ev-stage{position:absolute;z-index:2;inset:0;overflow:hidden;touch-action:none;background:transparent}
    #le-sky-view .le-ev-canvas{display:block;width:100%;height:100%;outline:none;touch-action:none;-webkit-tap-highlight-color:transparent}
  `;
  document.head.appendChild(style);

  let stage = null;
  let canvas = null;
  let T = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let earthGroup = null;
  let earthMesh = null;
  let earthGlobe = null;
  let earthInteractions = null;
  let earthAdministrativeLayer = null;
  let active = false;
  let activationGeneration = 0;
  let initialized = false;
  let initPromise = null;
  let drawFrame = 0;
  let animationFrame = 0;
  let resizeObserver = null;
  let baseDistance = 0;
  let entering = false;
  let lastWidth = 0;
  let lastHeight = 0;
  let lastPixelRatio = 0;
  let resizeSettleTimers = [];
  const fovRadians = FOV * Math.PI / 180;

  function makeStage() {
    if (stage?.isConnected) return;
    const root = document.getElementById("le-sky-view");
    if (!root) throw new Error("The shared Sky View stage is not ready.");
    stage = document.createElement("div");
    stage.id = STAGE_ID;
    stage.className = "le-ev-stage";
    stage.hidden = true;
    canvas = document.createElement("canvas");
    canvas.className = "le-ev-canvas";
    canvas.setAttribute("aria-label", "Interactive Earth globe");
    canvas.setAttribute("role", "img");
    stage.appendChild(canvas);
    root.appendChild(stage);
    resizeObserver?.observe(stage);
  }

  function viewport() {
    const rect = stage?.getBoundingClientRect?.() || { width: 0, height: 0 };
    const visual = window.visualViewport;
    return {
      width: Math.max(1, Math.round(rect.width || visual?.width || window.innerWidth || 1)),
      height: Math.max(1, Math.round(rect.height || visual?.height || window.innerHeight || 1))
    };
  }

  function distanceForDiameter(diameterFraction) {
    const size = viewport();
    const shortest = Math.max(1, Math.min(size.width, size.height));
    return size.height / (diameterFraction * shortest * Math.tan(fovRadians / 2));
  }

  function homeEquivalentDistance() { return distanceForDiameter(0.75); }
  function cinematicDistance() { return distanceForDiameter(TARGET_DIAMETER); }

  function queueDraw() {
    if (!active || !renderer || !scene || !camera || drawFrame) return;
    drawFrame = requestAnimationFrame(() => {
      drawFrame = 0;
      if (active && renderer && scene && camera) {
        earthAdministrativeLayer?.update(camera.position.z);
        renderer.render(scene, camera);
      }
    });
  }

  function stopCameraAnimation() {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
  }

  function animateCamera(target, duration = 860, onComplete = null) {
    stopCameraAnimation();
    if (!camera) return;
    const startDistance = camera.position.z;
    const startedAt = performance.now();
    const length = reducedMotion() ? 0 : duration;
    const tick = now => {
      if (!active || !camera) { animationFrame = 0; return; }
      const progress = length ? clamp((now - startedAt) / length, 0, 1) : 1;
      const eased = 1 - Math.pow(1 - progress, 3);
      camera.position.z = startDistance + (target - startDistance) * eased;
      camera.lookAt(0, 0, 0);
      queueDraw();
      if (progress < 1) animationFrame = requestAnimationFrame(tick);
      else { animationFrame = 0; onComplete?.(); }
    };
    if (!length) {
      camera.position.z = target;
      camera.lookAt(0, 0, 0);
      queueDraw();
      onComplete?.();
      return;
    }
    animationFrame = requestAnimationFrame(tick);
  }

  function zoomLimits() {
    return {
      minimum: cinematicDistance() * 0.86,
      maximum: baseDistance || homeEquivalentDistance()
    };
  }

  function setCameraDistance(distance) {
    if (!camera || !Number.isFinite(distance)) return;
    const limits = zoomLimits();
    camera.position.z = clamp(distance, limits.minimum, limits.maximum);
    camera.lookAt(0, 0, 0);
    earthAdministrativeLayer?.update(camera.position.z);
    queueDraw();
  }

  // Preserve Earth View's existing surface-anchored gesture behaviour. A drag
  // keeps the touched point under the finger; two fingers pinch to zoom.
  function attachSurfaceAnchoredInteractions() {
    const raycaster = new T.Raycaster();
    const pointerNdc = new T.Vector2();
    const anchorLocal = new T.Vector3();
    const anchorWorld = new T.Vector3();
    const targetWorld = new T.Vector3();
    const sphere = new T.Sphere(new T.Vector3(0, 0, 0), 1.001);
    const deltaRotation = new T.Quaternion();
    const worldXAxis = new T.Vector3(1, 0, 0);
    const localYAxis = new T.Vector3(0, 1, 0);
    const tiltRotation = new T.Quaternion();
    const headingRotation = new T.Quaternion();
    const pointers = new Map();
    const MIN_TILT = -1.15;
    const MAX_TILT = 1.15;
    let activePointerId = null;
    let pinchStartDistance = 0;
    let pinchStartCameraDistance = 0;
    let hasAnchor = false;
    let disposed = false;

    const isEnabled = () => !disposed && active && !!canvas?.isConnected;

    function updatePointerRay(x, y) {
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return false;
      pointerNdc.set(
        ((x - rect.left) / rect.width) * 2 - 1,
        -((y - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(pointerNdc, camera);
      return true;
    }

    function pickSurfacePoint(x, y, target) {
      if (!updatePointerRay(x, y)) return false;
      const hits = raycaster.intersectObject(earthMesh, true);
      if (!hits.length) return false;
      earthGroup.updateMatrixWorld(true);
      target.copy(hits[0].point);
      earthGroup.worldToLocal(target);
      return target.lengthSq() > 0;
    }

    function pointerRayToSphere(x, y, target) {
      if (!updatePointerRay(x, y)) return false;
      if (!raycaster.ray.intersectSphere(sphere, target)) return false;
      target.normalize();
      return true;
    }

    function clampGlobeTilt() {
      const q = earthGroup.quaternion;
      const headingHalf = Math.atan2(q.y, q.w);
      const sinHalfTilt = q.x * Math.cos(headingHalf) + q.z * Math.sin(headingHalf);
      const cosHalfTilt = Math.hypot(q.w, q.y);
      const tilt = 2 * Math.atan2(sinHalfTilt, cosHalfTilt);
      const boundedTilt = clamp(tilt, MIN_TILT, MAX_TILT);
      const heading = 2 * headingHalf;
      tiltRotation.setFromAxisAngle(worldXAxis, boundedTilt);
      headingRotation.setFromAxisAngle(localYAxis, heading);
      q.copy(tiltRotation).multiply(headingRotation).normalize();
    }

    function pointerDistance() {
      const values = [...pointers.values()];
      return values.length < 2 ? 0 : Math.hypot(
        values[0].x - values[1].x,
        values[0].y - values[1].y
      );
    }

    function beginAnchor(pointer) {
      hasAnchor = pickSurfacePoint(pointer.x, pointer.y, anchorLocal);
      activePointerId = hasAnchor ? pointer.id : null;
      return hasAnchor;
    }

    function onPointerDown(event) {
      if (!isEnabled() || (event.pointerType === "mouse" && event.button !== 0)) return;
      if (pointers.has(event.pointerId)) return;
      const pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      if (!pickSurfacePoint(pointer.x, pointer.y, anchorLocal)) return;
      pointers.set(event.pointerId, pointer);
      try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
      if (pointers.size === 1) {
        beginAnchor(pointer);
      } else if (pointers.size === 2) {
        hasAnchor = false;
        activePointerId = null;
        pinchStartDistance = Math.max(1, pointerDistance());
        pinchStartCameraDistance = camera.position.z;
      } else {
        pointers.delete(event.pointerId);
        try {
          if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
        } catch (_) {}
        return;
      }
      entering = false;
      stopCameraAnimation();
      event.preventDefault();
    }

    function onPointerMove(event) {
      if (!isEnabled() || !pointers.has(event.pointerId)) return;
      const pointer = pointers.get(event.pointerId);
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (pointers.size >= 2) {
        const distance = pointerDistance();
        if (pinchStartDistance > 0 && distance > 0) {
          setCameraDistance(pinchStartCameraDistance * pinchStartDistance / distance);
        }
        event.preventDefault();
        return;
      }
      if (pointers.size !== 1 || event.pointerId !== activePointerId || !hasAnchor) return;
      if (!pointerRayToSphere(pointer.x, pointer.y, targetWorld)) return;
      earthGroup.updateMatrixWorld(true);
      anchorWorld.copy(anchorLocal).applyQuaternion(earthGroup.quaternion).normalize();
      deltaRotation.setFromUnitVectors(anchorWorld, targetWorld);
      earthGroup.quaternion.premultiply(deltaRotation).normalize();
      clampGlobeTilt();
      earthGroup.updateMatrixWorld(true);
      queueDraw();
      event.preventDefault();
    }

    function finishPointer(event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);
      try {
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      } catch (_) {}
      if (pointers.size === 1) {
        const remaining = [...pointers.values()][0];
        beginAnchor(remaining);
      } else if (pointers.size >= 2) {
        hasAnchor = false;
        activePointerId = null;
        pinchStartDistance = Math.max(1, pointerDistance());
        pinchStartCameraDistance = camera.position.z;
      } else {
        hasAnchor = false;
        activePointerId = null;
        pinchStartDistance = 0;
      }
      if (event.cancelable) event.preventDefault();
    }

    function reset() {
      const capturedPointers = [...pointers.keys()];
      pointers.clear();
      hasAnchor = false;
      activePointerId = null;
      pinchStartDistance = 0;
      for (const pointerId of capturedPointers) {
        try {
          if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
        } catch (_) {}
      }
    }

    function dispose() {
      if (disposed) return;
      reset();
      disposed = true;
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", finishPointer);
      canvas.removeEventListener("pointercancel", finishPointer);
      canvas.removeEventListener("lostpointercapture", finishPointer);
    }

    canvas.addEventListener("pointerdown", onPointerDown, { passive: false });
    canvas.addEventListener("pointermove", onPointerMove, { passive: false });
    canvas.addEventListener("pointerup", finishPointer);
    canvas.addEventListener("pointercancel", finishPointer);
    canvas.addEventListener("lostpointercapture", finishPointer);
    return Object.freeze({ reset, dispose });
  }

  async function initializeRenderer() {
    if (initialized) return true;
    if (initPromise) return initPromise;
    makeStage();
    initPromise = (async () => {
      T = await import("../vendor/three.module.js");
      renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "low-power" });
      renderer.outputColorSpace = T.SRGBColorSpace;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0x02050b, 1);
      scene = new T.Scene();
      scene.background = new T.Color(0x02050b);
      const size = viewport();
      camera = new T.PerspectiveCamera(FOV, size.width / size.height, 0.1, 180);
      camera.position.set(0, 0, homeEquivalentDistance());
      camera.lookAt(0, 0, 0);

      const engineModule = await import("../EarthEngine/Core/earth-engine.js");
      const createEarthGlobe = engineModule.createEarthGlobe
        || engineModule.createGlobe
        || window.LiveEarthEngine?.createGlobe;
      if (typeof createEarthGlobe !== "function") {
        throw new Error("The reusable Earth Engine API is unavailable.");
      }

      // Use the Engine's single standard Earth texture and built-in daylight.
      // No per-view texture override, extra terrain, scanner, or custom layer.
      earthGlobe = await createEarthGlobe({
        THREE: T,
        radius: 1,
        geometryDetail: "high",
        maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
        atmosphere: true
      });
      earthGroup = earthGlobe.group;
      earthMesh = earthGlobe.surface;
      scene.add(earthGroup);

      // Administrative boundaries are an independent overlay. Their Natural Earth
      // GeoJSON is cached in the browser Cache API after the first online load.
      try {
        const boundaryModule = await import("../EarthEngine/Graphics/earth-administrative-layers.js");
        if (boundaryModule && window.LiveEarthAdministrativeLayers) {
          window.__liveEarthAdministrativeLayerPromise = window.LiveEarthAdministrativeLayers.create({
            THREE: T,
            earthGroup,
            cameraDistance: () => camera?.position?.z ?? Infinity
          }).then(layer => {
            earthAdministrativeLayer = layer;
            layer.update(camera?.position?.z ?? Infinity);
            queueDraw();
            return layer;
          }).catch(error => {
            console.warn("[LIVE // EARTH] Country/state boundaries could not be loaded; the base globe remains available.", error);
            return null;
          });
        }
      } catch (error) {
        console.warn("[LIVE // EARTH] Administrative boundary module unavailable.", error);
      }

      earthInteractions = attachSurfaceAnchoredInteractions();
      initialized = true;
      resizeRenderer(true);
      queueDraw();
      return true;
    })().catch(error => {
      initPromise = null;
      console.error("[LIVE // EARTH] Independent Earth renderer could not initialize.", error);
      throw error;
    });
    return initPromise;
  }

  function resizeRenderer(resetDistance = false) {
    if (!active || !renderer || !camera || !stage) return;
    const size = viewport();
    const previousBase = baseDistance || homeEquivalentDistance();
    const previousRatio = camera.position.z > 0 ? camera.position.z / previousBase : 1;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    if (size.width !== lastWidth || size.height !== lastHeight || pixelRatio !== lastPixelRatio) {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(size.width, size.height, false);
      lastWidth = size.width;
      lastHeight = size.height;
      lastPixelRatio = pixelRatio;
    }
    camera.aspect = size.width / size.height;
    camera.fov = FOV;
    camera.updateProjectionMatrix();
    baseDistance = homeEquivalentDistance();
    if (resetDistance) camera.position.z = baseDistance;
    else {
      const minimum = cinematicDistance() * 0.86;
      camera.position.z = clamp(baseDistance * previousRatio, minimum, baseDistance);
    }
    camera.lookAt(0, 0, 0);
    queueDraw();
  }

  function queueResize(settle = false) {
    if (!active) return;
    const continueEntry = entering;
    if (settle) {
      resizeSettleTimers.forEach(timer => clearTimeout(timer));
      resizeSettleTimers = [100, 300, 650].map(delay => window.setTimeout(() => {
        if (!active) return;
        stopCameraAnimation();
        resizeRenderer(false);
        if (continueEntry && entering) {
          animateCamera(cinematicDistance(), 380, () => { entering = false; });
        }
      }, delay));
    }
    requestAnimationFrame(() => {
      if (!active) return;
      stopCameraAnimation();
      resizeRenderer(false);
      if (continueEntry && entering) {
        animateCamera(cinematicDistance(), 380, () => { entering = false; });
      }
    });
  }

  function activate() {
    active = true;
    const activation = ++activationGeneration;
    makeStage();
    stage.hidden = false;
    initializeRenderer().then(() => {
      if (!active || activation !== activationGeneration) return;
      resizeRenderer(true);
      camera.position.z = baseDistance;
      camera.lookAt(0, 0, 0);
      queueDraw();
      entering = true;
      // Keep the existing 900 ms cubic ease-out Earth entrance.
      animateCamera(cinematicDistance(), 900, () => { entering = false; });
    }).catch(() => {});
    window.dispatchEvent(new CustomEvent("live-earth-exclusive-mode", { detail: { active: true } }));
  }

  function deactivate() {
    active = false;
    activationGeneration++;
    entering = false;
    stopCameraAnimation();
    earthInteractions?.reset();
    if (drawFrame) cancelAnimationFrame(drawFrame);
    drawFrame = 0;
    resizeSettleTimers.forEach(timer => clearTimeout(timer));
    resizeSettleTimers = [];
    if (stage) stage.hidden = true;
    window.dispatchEvent(new CustomEvent("live-earth-exclusive-mode", { detail: { active: false } }));
  }

  window.addEventListener("resize", () => queueResize(false), { passive: true });
  window.addEventListener("orientationchange", () => queueResize(true), { passive: true });
  window.addEventListener("pageshow", () => queueResize(true), { passive: true });
  window.visualViewport?.addEventListener("resize", () => queueResize(true), { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!active) return;
    if (document.hidden) {
      if (drawFrame) cancelAnimationFrame(drawFrame);
      drawFrame = 0;
    } else queueDraw();
  });
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => queueResize(false));
  }

  function registerModule() {
    if (!window.LiveEarthViewModules || window.LiveEarthViewModules.has("earth-independent-renderer")) return;
    window.LiveEarthViewModules.register("earth-independent-renderer", {
      views: ["earth"],
      activate,
      deactivate
    });
    window.__liveEarthEarthRendererInstalled = true;
    window.dispatchEvent(new Event("live-earth-startup-ready"));
  }

  function registerAfterSkyHost() {
    if (window.LiveEarthSkyViews && document.getElementById("le-sky-view")) {
      registerModule();
      return;
    }
    window.addEventListener("live-earth-sky-view-ready", registerModule, { once: true });
  }

  if (window.LiveEarthViewModules) registerAfterSkyHost();
  else window.addEventListener("live-earth-view-modules-ready", registerAfterSkyHost, { once: true });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !window.LiveEarthViewManager?.isActive("earth")) return;
    window.LiveEarthViewManager.requestView("home");
  });
})();
