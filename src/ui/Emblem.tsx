/**
 * The Spectra orbital emblem: two intersecting orbital paths, a central star
 * and one restrained satellite. Drawn from a 64-unit grid so it stays legible
 * down to 16 px. The packaged app icon is the same emblem on an Obsidian tile
 * (src-tauri/icons/emblem.svg).
 */
export function Emblem({ size = 28, title }: { size?: number; title?: string }) {
  return (
    <svg
      className="emblem"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <g fill="none" stroke="var(--brand)" strokeWidth="3" strokeLinecap="round">
        <ellipse cx="32" cy="32" rx="27" ry="11" transform="rotate(-28 32 32)" />
        <ellipse cx="32" cy="32" rx="27" ry="11" transform="rotate(28 32 32)" opacity="0.62" />
      </g>
      <circle cx="32" cy="32" r="7" fill="var(--ivory)" />
      <circle cx="55.5" cy="20" r="3.6" fill="var(--brand)" />
    </svg>
  );
}
