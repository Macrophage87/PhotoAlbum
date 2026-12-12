import { ChristmasArt, christmasMarker, christmasMotif } from "../art/ChristmasArt";
import type { Theme } from "../types";

/** For Christmases and winter holidays: evergreen, cranberry red and candle gold on a warm cream page. */
export const christmasTheme: Theme = {
  key: "christmas",
  name: "Christmas",
  description: "Evergreen, cranberry red and gold on snowy cream, for Christmases and holiday gatherings.",
  palette: {
    bg: "#fbf8f1",
    surface: "#ffffff",
    surfaceAlt: "#f1ece0",
    text: "#1b2a1f",
    textMuted: "#5a6256",
    primary: "#1e5631",
    primaryFg: "#ffffff",
    accent: "#b3132b",
    accentFg: "#ffffff",
    border: "#e2dacb",
    controlBorder: "#7f7a6c",
    ring: "#1e5631",
  },
  fonts: { display: "var(--font-atkinson), system-ui, sans-serif", body: "var(--font-atkinson), system-ui, sans-serif" },
  radius: "0.75rem",
  headerArt: ChristmasArt,
  map: { trackColor: "#b3132b", photoMarkerColor: "#1e5631", clusterColor: "#b3132b", canvasFilter: "saturate(0.9) brightness(1.03)" },
  markerIcon: christmasMarker,
  motif: { pattern: christmasMotif, opacity: 0.35 },
  swatch: ["#1e5631", "#b3132b", "#f2c14e"],
};
