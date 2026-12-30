"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";

/**
 * Real 3D animated hero background using Three.js.
 *
 * - Glowing neural particle network: nodes drift in 3D, nearby pairs draw
 *   connecting strands (blue/purple/magenta).
 * - Drifting Gmail / Drive / YouTube icon trails: three tilted lanes of
 *   glowing brand icons flowing in perspective across the background (they
 *   fade out around Basanti so her own ring stays clean).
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

    // ---- Service icon trails: Gmail / Drive / YouTube rows drifting in 3D ----
    const ICON_KINDS = ["gmail", "drive", "youtube"] as const;
    const iconTextures = {
      gmail: makeServiceIconTexture("gmail"),
      drive: makeServiceIconTexture("drive"),
      youtube: makeServiceIconTexture("youtube"),
    };
    const iconGeom = new THREE.PlaneGeometry(1, 1);
    const laneDefs = [
      { y: -17, z: -6, x: -18, rotY: 0.42, rotZ: -0.16, dir: 1, speed: 2.6, count: 9, size: 4.8, opacity: 0.62, startKind: 0, order: 3 },
      { y: 10, z: -18, x: -8, rotY: -0.36, rotZ: 0.2, dir: -1, speed: 2.0, count: 10, size: 5.4, opacity: 0.45, startKind: 1, order: 2 },
      { y: 24, z: -30, x: -14, rotY: 0.28, rotZ: -0.12, dir: 1, speed: 1.5, count: 11, size: 5.8, opacity: 0.3, startKind: 2, order: 1 },
      // Extra lane on the far left so the trails fill the copy side too.
      { y: 2, z: -24, x: -38, rotY: -0.3, rotZ: 0.18, dir: -1, speed: 1.7, count: 8, size: 5.2, opacity: 0.5, startKind: 0, order: 2 },
    ];
    const SPAN = 150;
    type IconNode = { mesh: THREE.Mesh; baseY: number; phase: number; tilt: number; depth: number; baseOpacity: number };
    type IconLane = {
      group: THREE.Group;
      nodes: IconNode[];
      dir: number;
      speed: number;
      spacing: number;
      half: number;
      materials: THREE.MeshBasicMaterial[];
      textures: THREE.Texture[];
    };
    const lanes: IconLane[] = laneDefs.map((def, laneIdx) => {
      const group = new THREE.Group();
      group.position.set(def.x ?? 0, def.y, def.z);
      group.rotation.y = def.rotY;
      group.rotation.z = def.rotZ;
      scene.add(group);
      const spacing = SPAN / def.count;
      const half = SPAN / 2;
      const materials: THREE.MeshBasicMaterial[] = [];
      const textures: THREE.Texture[] = [];
      const nodes: IconNode[] = [];
      for (let i = 0; i < def.count; i++) {
        const kind = ICON_KINDS[(i + def.startKind) % ICON_KINDS.length];
        const tex = iconTextures[kind];
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          opacity: def.opacity,
          depthWrite: false,
          depthTest: false,
        });
        materials.push(mat);
        textures.push(tex);
        const mesh = new THREE.Mesh(iconGeom, mat);
        const size = def.size * (0.86 + 0.14 * ((i * 37) % 10) / 10);
        mesh.scale.setScalar(size);
        mesh.position.set(-half + spacing * (i + 0.5), 0, 0);
        mesh.renderOrder = def.order;
        group.add(mesh);
        nodes.push({
          mesh,
          baseY: 0,
          phase: i * 0.9 + laneIdx * 1.7,
          tilt: ((i + laneIdx) % 2 === 0 ? 1 : -1) * 0.09,
          depth: ((i * 53) % 10) / 10 - 0.5,
          baseOpacity: def.opacity,
        });
      }
      return { group, nodes, dir: def.dir, speed: def.speed, spacing, half, materials, textures };
    });

    // Keep-out zone: icons fade out around Basanti and her own ring so
    // nothing drifts across her ring on screen. Her ring itself stays pure
    // CSS (AvatarRings) — no extra 3D animation is drawn on top of it.
    const voiceCenter = new THREE.Vector3();
    const avatarNDC = new THREE.Vector3();
    const iconNDC = new THREE.Vector3();

    const placeVoiceCenter = () => {
      // Centre of Basanti's ring: right column on desktop, top on mobile.
      if (width() < 900) voiceCenter.set(0, 27, -12);
      else voiceCenter.set(33, 19, -12);
    };
    placeVoiceCenter();

    const updateIcons = (dt: number, time: number) => {
      camera.updateMatrixWorld();
      avatarNDC.copy(voiceCenter).project(camera);
      for (const lane of lanes) {
        for (const node of lane.nodes) {
          const p = node.mesh.position;
          p.x += lane.dir * lane.speed * dt;
          if (p.x > lane.half) p.x -= SPAN;
          else if (p.x < -lane.half) p.x += SPAN;
          p.y = node.baseY + Math.sin(time * 1.1 + node.phase) * 0.7;
          p.z = node.depth * 2.4 + Math.sin(time * 0.7 + node.phase * 1.3) * 1.2;
          node.mesh.rotation.z = node.tilt + Math.sin(time * 0.8 + node.phase) * 0.14;
          node.mesh.rotation.x = Math.sin(time * 0.55 + node.phase * 0.7) * 0.12;
          // Fade the icon out while it crosses the avatar's ring area.
          node.mesh.getWorldPosition(iconNDC).project(camera);
          const dx = (iconNDC.x - avatarNDC.x) * camera.aspect;
          const dy = iconNDC.y - avatarNDC.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const fade = THREE.MathUtils.smoothstep(dist, 0.4, 0.52);
          node.mesh.visible = fade > 0.01;
          (node.mesh.material as THREE.MeshBasicMaterial).opacity = node.baseOpacity * fade;
        }
      }
    };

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
      placeVoiceCenter();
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
    let elapsed = 0; // real seconds — keeps every animation frame-rate independent
    const clock = new THREE.Clock();

    const renderStatic = () => {
      // One frame for reduced-motion users.
      updateIcons(0, 0);
      renderer.render(scene, camera);
    };

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (!visible) {
        clock.getDelta();
        return;
      }
      const dt = Math.min(clock.getDelta(), 0.05);
      elapsed += dt;

      // Drifting Gmail / Drive / YouTube icon trails (kept away from Basanti's ring).
      updateIcons(dt, elapsed);

      const pos = pGeom.attributes.position.array as Float32Array;
      const frame = dt * 60; // velocity fields were tuned per-frame at 60fps
      for (let i = 0; i < COUNT; i++) {
        pos[i * 3] += velocities[i * 3] * frame;
        pos[i * 3 + 1] += velocities[i * 3 + 1] * frame;
        pos[i * 3 + 2] += velocities[i * 3 + 2] * frame;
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

      // Parallax: ease camera toward target.
      const ease = Math.min(1, dt * 2.4);
      camera.position.x += (target.x - camera.position.x) * ease;
      camera.position.y += (target.y - camera.position.y) * ease;
      camera.lookAt(0, 0, 0);

      // Slow whole-cloud rotation for life.
      points.rotation.y += 0.048 * dt;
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
      iconGeom.dispose();
      iconTextures.gmail.dispose();
      iconTextures.drive.dispose();
      iconTextures.youtube.dispose();
      for (const lane of lanes) {
        for (const m of lane.materials) m.dispose();
      }
      sprite.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={mountRef} className={className} aria-hidden="true" />;
}

type ServiceKind = "gmail" | "drive" | "youtube";

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawGmailIcon(ctx: CanvasRenderingContext2D) {
  // White envelope body
  ctx.fillStyle = "#f8fafc";
  roundRectPath(ctx, 54, 80, 148, 104, 16);
  ctx.fill();
  // Left blue bar
  ctx.fillStyle = "#4285F4";
  roundRectPath(ctx, 54, 80, 28, 104, 14);
  ctx.fill();
  // Right green bar
  ctx.fillStyle = "#34A853";
  roundRectPath(ctx, 174, 80, 28, 104, 14);
  ctx.fill();
  // Red M chevron
  ctx.strokeStyle = "#EA4335";
  ctx.lineWidth = 22;
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(64, 86);
  ctx.lineTo(128, 138);
  ctx.lineTo(192, 86);
  ctx.stroke();
}

function drawDriveIcon(ctx: CanvasRenderingContext2D) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 24;
  // Green left side
  ctx.strokeStyle = "#00AC47";
  ctx.beginPath();
  ctx.moveTo(128, 64);
  ctx.lineTo(78, 176);
  ctx.stroke();
  // Yellow right side
  ctx.strokeStyle = "#FFBA00";
  ctx.beginPath();
  ctx.moveTo(128, 64);
  ctx.lineTo(178, 176);
  ctx.stroke();
  // Blue bottom
  ctx.strokeStyle = "#2684FC";
  ctx.beginPath();
  ctx.moveTo(80, 176);
  ctx.lineTo(176, 176);
  ctx.stroke();
}

function drawYouTubeIcon(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = "#FF0033";
  roundRectPath(ctx, 40, 70, 176, 116, 32);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(110, 100);
  ctx.lineTo(110, 156);
  ctx.lineTo(162, 128);
  ctx.closePath();
  ctx.fill();
}

/** Draws a glowing brand-style service icon (Gmail / Drive / YouTube) to a texture. */
function makeServiceIconTexture(kind: ServiceKind): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d")!;
  const glow =
    kind === "gmail" ? "234,67,53" : kind === "drive" ? "38,132,252" : "255,0,51";

  // Soft brand-colored halo behind the icon.
  const halo = ctx.createRadialGradient(S / 2, S / 2, S * 0.12, S / 2, S / 2, S * 0.5);
  halo.addColorStop(0, `rgba(${glow},0.4)`);
  halo.addColorStop(0.55, `rgba(${glow},0.13)`);
  halo.addColorStop(1, `rgba(${glow},0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, S, S);

  ctx.save();
  ctx.shadowColor = `rgba(${glow},0.9)`;
  ctx.shadowBlur = 22;
  if (kind === "gmail") drawGmailIcon(ctx);
  else if (kind === "drive") drawDriveIcon(ctx);
  else drawYouTubeIcon(ctx);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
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
