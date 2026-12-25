"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";

/**
 * Real 3D animated hero background using Three.js.
 *
 * - Glowing neural particle network: nodes drift in 3D, nearby pairs draw
 *   connecting strands (blue/purple/magenta).
 * - A rotating holographic ring around the centre.
 * - Gentle mouse-move parallax of the whole cloud.
 *
 * Performance:
 * - Caps devicePixelRatio at 1.5.
 * - Reduces particle count on small screens / low-end.
 * - Pauses the render loop when the hero is off-screen (IntersectionObserver)
 *   or the tab is hidden (visibilitychange).
 * - Respects prefers-reduced-motion (renders a static frame, no loop).
 * - If WebGL is unavailable, the component renders nothing and the CSS
 *   gradient fallback behind it shows through.
 */
export default function HeroBackground({ className }: { className?: string }) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    // WebGL availability check — bail to CSS fallback if unavailable.
    let renderer: THREE.WebGLRenderer;
    try {
      const canvas = document.createElement("canvas");
      const gl =
        canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (!gl) return;
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    const width = () => mount.clientWidth;
    const height = () => mount.clientHeight;
    const isMobile = () => window.innerWidth < 768;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(width(), height());
    renderer.setClearColor(0x000000, 0);
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.position = "absolute";
    renderer.domElement.style.inset = "0";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.pointerEvents = "none";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      60,
      width() / height(),
      0.1,
      1000
    );
    camera.position.z = 60;

    // ---- Particle network ----
    const COUNT = isMobile() ? 90 : 170;
    const positions = new Float32Array(COUNT * 3);
    const velocities = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);
    const palette = [
      new THREE.Color(0x38bdf8), // neon blue
      new THREE.Color(0x7c5cff), // neon purple
      new THREE.Color(0x22d3ee), // neon cyan
      new THREE.Color(0xe2589a), // magenta
    ];
    const SPREAD = 70;
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = (Math.random() - 0.5) * SPREAD;
      positions[i * 3 + 1] = (Math.random() - 0.5) * SPREAD * 0.7;
      positions[i * 3 + 2] = (Math.random() - 0.5) * SPREAD * 0.6;
      velocities[i * 3] = (Math.random() - 0.5) * 0.04;
      velocities[i * 3 + 1] = (Math.random() - 0.5) * 0.04;
      velocities[i * 3 + 2] = (Math.random() - 0.5) * 0.02;
      const c = palette[(Math.random() * palette.length) | 0];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    const pGeom = new THREE.BufferGeometry();
    pGeom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    pGeom.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    // Soft round sprite texture for glowing dots.
    const sprite = makeSpriteTexture();
    const pMat = new THREE.PointsMaterial({
      size: 1.6,
      map: sprite,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(pGeom, pMat);
    scene.add(points);

    // ---- Connection strands (lines between near nodes) ----
    const MAX_LINES = isMobile() ? 120 : 260;
    const linePos = new Float32Array(MAX_LINES * 2 * 3);
    const lineCol = new Float32Array(MAX_LINES * 2 * 3);
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute("position", new THREE.BufferAttribute(linePos, 3));
    lineGeom.setAttribute("color", new THREE.BufferAttribute(lineCol, 3));
    const lineMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(lineGeom, lineMat);
    scene.add(lines);

    // ---- Holographic ring ----
    const ringGeom = new THREE.TorusGeometry(26, 0.35, 16, 120);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x7c5cff,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    ring.rotation.x = Math.PI / 2.4;
    scene.add(ring);

    const ring2Geom = new THREE.TorusGeometry(32, 0.18, 12, 100);
    const ring2Mat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
    });
    const ring2 = new THREE.Mesh(ring2Geom, ring2Mat);
    ring2.rotation.x = Math.PI / 3;
    ring2.rotation.y = 0.4;
    scene.add(ring2);

    // ---- Parallax target ----
    const target = { x: 0, y: 0 };
    const onPointer = (e: PointerEvent) => {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      target.x = nx * 6;
      target.y = -ny * 4;
    };
    window.addEventListener("pointermove", onPointer, { passive: true });

    // ---- Resize ----
    const onResize = () => {
      camera.aspect = width() / height();
      camera.updateProjectionMatrix();
      renderer.setSize(width(), height());
    };
    window.addEventListener("resize", onResize);

    // ---- Pause when off-screen or tab hidden ----
    let visible = true;
    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.01 }
    );
    io.observe(mount);
    const onVis = () => {
      visible = !document.hidden;
    };
    document.addEventListener("visibilitychange", onVis);

    const LINK_DIST = isMobile() ? 16 : 13;
    let rafId = 0;
    let t = 0;

    const renderStatic = () => {
      // One frame for reduced-motion users.
      renderer.render(scene, camera);
    };

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (!visible) return;
      t += 0.01;

      const pos = pGeom.attributes.position.array as Float32Array;
      for (let i = 0; i < COUNT; i++) {
        pos[i * 3] += velocities[i * 3];
        pos[i * 3 + 1] += velocities[i * 3 + 1];
        pos[i * 3 + 2] += velocities[i * 3 + 2];
        // wrap within spread cube
        for (let k = 0; k < 3; k++) {
          const idx = i * 3 + k;
          if (pos[idx] > SPREAD / 2) pos[idx] = -SPREAD / 2;
          if (pos[idx] < -SPREAD / 2) pos[idx] = SPREAD / 2;
        }
      }
      pGeom.attributes.position.needsUpdate = true;

      // Build connection lines.
      let li = 0;
      const lpos = lineGeom.attributes.position.array as Float32Array;
      const lcol = lineGeom.attributes.color.array as Float32Array;
      for (let i = 0; i < COUNT && li < MAX_LINES; i++) {
        for (let j = i + 1; j < COUNT && li < MAX_LINES; j++) {
          const dx = pos[i * 3] - pos[j * 3];
          const dy = pos[i * 3 + 1] - pos[j * 3 + 1];
          const dz = pos[i * 3 + 2] - pos[j * 3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < LINK_DIST * LINK_DIST) {
            const a = 1 - Math.sqrt(d2) / LINK_DIST;
            lpos[li * 6] = pos[i * 3];
            lpos[li * 6 + 1] = pos[i * 3 + 1];
            lpos[li * 6 + 2] = pos[i * 3 + 2];
            lpos[li * 6 + 3] = pos[j * 3];
            lpos[li * 6 + 4] = pos[j * 3 + 1];
            lpos[li * 6 + 5] = pos[j * 3 + 2];
            // color from node i, faded by distance
            lcol[li * 6] = colors[i * 3] * a;
            lcol[li * 6 + 1] = colors[i * 3 + 1] * a;
            lcol[li * 6 + 2] = colors[i * 3 + 2] * a;
            lcol[li * 6 + 3] = colors[j * 3] * a;
            lcol[li * 6 + 4] = colors[j * 3 + 1] * a;
            lcol[li * 6 + 5] = colors[j * 3 + 2] * a;
            li++;
          }
        }
      }
      // Hide unused line segments by zeroing them out.
      for (let k = li * 6; k < MAX_LINES * 6; k++) lpos[k] = 0;
      lineGeom.attributes.position.needsUpdate = true;
      lineGeom.attributes.color.needsUpdate = true;
      lineGeom.setDrawRange(0, li * 2);

      // Rotate rings.
      ring.rotation.z += 0.0025;
      ring2.rotation.z -= 0.0017;
      ringMat.opacity = 0.32 + Math.sin(t) * 0.08;
      ring2Mat.opacity = 0.24 + Math.cos(t * 1.3) * 0.06;

      // Parallax: ease camera toward target.
      camera.position.x += (target.x - camera.position.x) * 0.04;
      camera.position.y += (target.y - camera.position.y) * 0.04;
      camera.lookAt(0, 0, 0);

      // Slow whole-cloud rotation for life.
      points.rotation.y += 0.0008;
      lines.rotation.y = points.rotation.y;

      renderer.render(scene, camera);
    };

    if (reduceMotion) {
      renderStatic();
    } else {
      animate();
    }

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVis);
      io.disconnect();
      pGeom.dispose();
      pMat.dispose();
      lineGeom.dispose();
      lineMat.dispose();
      ringGeom.dispose();
      ringMat.dispose();
      ring2Geom.dispose();
      ring2Mat.dispose();
      sprite.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={mountRef} className={className} aria-hidden="true" />;
}

/** Soft radial sprite texture so points look like glowing orbs, not squares. */
function makeSpriteTexture(): THREE.Texture {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2
  );
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.85)");
  g.addColorStop(0.55, "rgba(255,255,255,0.25)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}
