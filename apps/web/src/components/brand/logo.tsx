/** WorkSphere orbit mark + wordmark. The mark is decorative; the name is real text. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="16" cy="16" r="9" fill="none" stroke="var(--ws-accent)" strokeWidth="2.6" />
      <ellipse
        cx="16" cy="16" rx="14" ry="5" fill="none" stroke="var(--ws-accent)" strokeWidth="1.6"
        strokeOpacity=".75" transform="rotate(-25 16 16)"
      />
      <rect x="24.5" y="6" width="5" height="5" fill="var(--ws-accent)" opacity=".7" shapeRendering="crispEdges" />
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark size={size} />
      <span className="font-mono text-base font-bold text-strong">WorkSphere</span>
    </span>
  );
}
