import { SwampArt, swampMarker, swampMotif } from "../art/SwampArt";
import type { Theme } from "../types";

export const swampTheme: Theme = {
  key: "swamp",
  name: "Swamp",
  description: "Deep greens, cypress brown and egret white for the Everglades.",
  palette: {
    bg: "#f3f5ef",
    surface: "#ffffff",
    surfaceAlt: "#e6ebdd",
    text: "#1c2a1e",
    textMuted: "#5c6b5e",
    primary: "#1f4d2e",
    primaryFg: "#ffffff",
    accent: "#e07a2f",
    accentFg: "#ffffff",
    border: "#d2dac8",
    controlBorder: "#778273",
    ring: "#1f4d2e",
  },
  fonts: { display: "var(--font-atkinson), system-ui, sans-serif", body: "var(--font-atkinson), system-ui, sans-serif" },
  radius: "1rem",
  headerArt: SwampArt,
  map: { trackColor: "#1f4d2e", photoMarkerColor: "#e07a2f", clusterColor: "#173a23", canvasFilter: "hue-rotate(-8deg) saturate(0.9)" },
  markerIcon: swampMarker,
  motif: { pattern: swampMotif, opacity: 0.35 },
  swatch: ["#1f4d2e", "#e07a2f", "#f3f5ef"],
};
