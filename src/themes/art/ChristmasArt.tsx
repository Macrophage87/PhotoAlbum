import { ArtFrame } from "./shared";

/** A snowy winter night: a starlit sky, a lit cottage, a decorated evergreen with a gold star, and falling snow. */
export function ChristmasArt({ className }: { className?: string }) {
  const snow = [
    [60, 40, 3], [140, 90, 2], [210, 30, 2.5], [290, 120, 2], [360, 60, 3], [430, 20, 2], [500, 100, 2.5], [570, 45, 2],
    [640, 130, 2], [700, 25, 3], [770, 85, 2], [840, 40, 2.5], [1010, 60, 2], [1080, 115, 3], [1150, 35, 2], [1190, 90, 2],
    [100, 150, 2], [330, 170, 2.5], [600, 160, 2], [1040, 160, 2.5],
  ];
  const pines = [30, 80, 1110, 1160];
  const baubles: [number, number, string][] = [
    [895, 120, "#c8102e"], [928, 142, "#f2c14e"], [870, 162, "#f2c14e"], [915, 180, "#c8102e"], [950, 196, "#ffffff"],
    [860, 200, "#c8102e"], [900, 90, "#ffffff"],
  ];
  return (
    <ArtFrame className={className} id="xm" skyFrom="#0c1f3f" skyTo="#2f5a7a">
      <g fill="#ffffff">
        {snow.map(([x, y, r]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={r} opacity="0.85" />
        ))}
      </g>
      <circle cx="1020" cy="55" r="22" fill="#fff6d5" opacity="0.95" />
      <circle cx="1029" cy="49" r="19" fill="#18335a" />
      {/* Rolling snowy hills */}
      <path d="M0 190 Q200 150 420 182 T820 176 T1200 168 V240 H0 Z" fill="#c9d9e8" />
      <path d="M0 212 Q260 188 560 210 T1200 204 V240 H0 Z" fill="#eef3f8" />
      {/* Distant evergreens */}
      <g fill="#1e5631">
        {pines.map((x) => (
          <path key={x} d={`M${x} 214 L${x + 16} 168 L${x + 32} 214 Z M${x + 4} 192 L${x + 16} 156 L${x + 28} 192 Z`} />
        ))}
      </g>
      {/* Cottage with warm windows and a snowy roof; kept near the middle so a phone's narrower header still shows it */}
      <g transform="translate(110 0)">
        <rect x="240" y="160" width="130" height="56" fill="#7a2e22" />
        <path d="M226 164 L305 116 L384 164 Z" fill="#4a1f19" />
        <path d="M222 166 L305 112 L388 166 L380 170 L305 122 L230 170 Z" fill="#ffffff" />
        <rect x="335" y="122" width="16" height="30" fill="#4a1f19" />
        <rect x="332" y="118" width="22" height="6" fill="#ffffff" />
        <rect x="258" y="176" width="26" height="22" fill="#ffd76a" />
        <rect x="326" y="176" width="26" height="22" fill="#ffd76a" />
        <path d="M258 187 H284 M271 176 V198 M326 187 H352 M339 176 V198" stroke="#7a2e22" strokeWidth="2.5" />
        <rect x="294" y="182" width="22" height="34" fill="#1e5631" />
        <circle cx="305" cy="194" r="7" fill="none" stroke="#2e7d46" strokeWidth="3" />
        <circle cx="305" cy="187" r="2" fill="#c8102e" />
      </g>
      {/* The decorated tree */}
      <g transform="translate(-130 0)">
        <rect x="898" y="214" width="16" height="16" fill="#5b3a1e" />
        <path d="M906 70 L858 140 L878 138 L846 182 L868 180 L834 218 L978 218 L944 180 L966 182 L934 138 L954 140 Z" fill="#1e5631" />
        <path d="M868 120 Q906 140 944 118 M856 166 Q906 188 956 164 M846 204 Q906 224 966 202" fill="none" stroke="#f2c14e" strokeWidth="2.5" />
        {baubles.map(([x, y, c]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="6" fill={c} stroke="#0f2e1a" strokeWidth="1" />
        ))}
        <path d="M906 48 L911 62 L926 62 L914 71 L918 86 L906 77 L894 86 L898 71 L886 62 L901 62 Z" fill="#f2c14e" />
        <rect x="868" y="216" width="22" height="18" fill="#c8102e" />
        <path d="M879 216 V234 M868 225 H890" stroke="#f2c14e" strokeWidth="3" />
        <rect x="922" y="220" width="20" height="14" fill="#f2c14e" />
        <path d="M932 220 V234" stroke="#c8102e" strokeWidth="3" />
      </g>
      <path d="M0 232 H1200 V240 H0 Z" fill="#ffffff" />
    </ArtFrame>
  );
}

export const christmasMarker =
  '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" fill="#1e5631" stroke="#fff" stroke-width="2.5"/><path d="M18 8 L11 18 H14 L9.5 25 H26.5 L22 18 H25 Z" fill="#e8f2ea"/><rect x="16.5" y="25" width="3" height="3" fill="#e8f2ea"/><circle cx="16" cy="17" r="1.4" fill="#c8102e"/><circle cx="20.5" cy="21.5" r="1.4" fill="#c8102e"/><circle cx="14.5" cy="22.5" r="1.4" fill="#c8102e"/></svg>';
/** Holly sprigs: two leaves and three berries, repeated along dividers. */
export const christmasMotif =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="16" viewBox="0 0 40 16"><path d="M8 9 Q12 3 18 7 Q14 9 16 13 Q10 13 8 9 Z M32 9 Q28 3 22 7 Q26 9 24 13 Q30 13 32 9 Z" fill="#1e5631"/><circle cx="18.5" cy="9" r="1.8" fill="#b3132b"/><circle cx="21.5" cy="9" r="1.8" fill="#b3132b"/><circle cx="20" cy="11.5" r="1.8" fill="#b3132b"/></svg>',
  );
