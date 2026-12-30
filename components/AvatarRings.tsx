/**
 * Holographic orbital rings + bloom centered on the avatar itself.
 *
 * Kept separate from TechOverlay so the rings are always centered on the
 * avatar (never drifting or clipped by the surrounding layout) on the
 * login and landing pages. Pure CSS, no JS.
 */
export default function AvatarRings() {
  return (
    <div className="avatar-rings" aria-hidden="true">
      <div className="tech-orbit-bloom" />
      <div className="tech-orbit tech-orbit--1" />
      <div className="tech-orbit tech-orbit--2" />
      <div className="tech-orbit tech-orbit--3" />
    </div>
  );
}
