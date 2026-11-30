/* Componentes de marca: logotipo AEGIS VAULT en variantes */

export function AegisMark({ size = 36, mono = false, light = false, className = "" }: { size?: number; mono?: boolean; light?: boolean; className?: string }) {
  const gid = `${size}${light ? "l" : ""}${mono ? "m" : ""}`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true" role="img">
      {mono ? (
        <>
          <path d="M32 4 L56 14 V32 C56 46 46 55 32 60 C18 55 8 46 8 32 V14 Z" fill={light ? "#FFFFFF" : "currentColor"} />
          <path d="M32 4 L56 14 L32 26 Z" fill={light ? "rgba(255,255,255,0.55)" : "rgba(0,0,0,0.35)"} />
          <circle cx="32" cy="30" r="6.5" fill={light ? "#315EFB" : "#FFFFFF"} />
          <path d="M30 33 h4 l1.6 12 h-7.2 Z" fill={light ? "#315EFB" : "#FFFFFF"} />
        </>
      ) : (
        <>
          <defs>
            <linearGradient id={`avFace1-${gid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor={light ? "#6B8DFF" : "#315EFB"} />
              <stop offset="1" stopColor={light ? "#3E63E0" : "#2347C8"} />
            </linearGradient>
          </defs>
          <path d="M32 4 L56 14 V32 C56 46 46 55 32 60 C18 55 8 46 8 32 V14 Z" fill={`url(#avFace1-${gid})`} />
          <path d="M32 4 L56 14 L32 26 Z" fill={light ? "#93AEFF" : "#5B82FF"} opacity="0.9" />
          <path d="M8 14 L32 26 L8 38 Z" fill={light ? "#3E63E0" : "#2749CE"} opacity="0.85" />
          <path d="M56 14 L32 26 L56 38 Z" fill={light ? "#7E99FF" : "#4A72F7"} opacity="0.8" />
          <circle cx="32" cy="30" r="6.5" fill={light ? "#0E1B4A" : "#FFFFFF"} />
          <path d="M30 33 h4 l1.6 12 h-7.2 Z" fill={light ? "#0E1B4A" : "#FFFFFF"} />
          <circle cx="32" cy="30" r="3" fill={light ? "#6B8DFF" : "#315EFB"} />
        </>
      )}
    </svg>
  );
}

export function AegisLogo({ dark = false, mono = false, size = 34, tagline, className = "" }: { dark?: boolean; mono?: boolean; size?: number; tagline?: string; className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <AegisMark size={size} light={dark} mono={mono} />
      <div className="leading-tight">
        <div
          className="font-bold select-none"
          style={{ fontSize: size * 0.5, letterSpacing: "0.14em" }}
        >
          AEGIS VAULT
        </div>
        {tagline ? (
          <div className="text-[11px] opacity-70" style={{ letterSpacing: "0.02em" }}>
            {tagline}
          </div>
        ) : null}
      </div>
    </div>
  );
}
