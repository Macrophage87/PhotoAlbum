import { DesertArt, desertMarker, desertMotif } from "../art/DesertArt";
import type { Theme } from "../types";

export const desertTheme: Theme = {
  key: "desert",
  name: "Desert Canyon",
  description: "Terracotta, sandstone and sage under a turquoise sky.",
  palette: {
    bg: "#faf5ef",
    surface: "#fffdf9",
    surfaceAlt: "#f2e8dc",
    text: "#3b2a1e",
    textMuted: "#786555",
    primary: "#a84c24",
    primaryFg: "#ffffff",
    accent: "#2aa1a8",
    accentFg: "#ffffff",
    border: "#e5d8c8",
    controlBorder: "#8b7c6e",
    ring: "#a84c24",
  },
  fonts: { display: "var(--font-atkinson), system-ui, sans-serif", body: "var(--font-atkinson), system-ui, sans-serif" },
  radius: "0.5rem",
  headerArt: DesertArt,
  map: { trackColor: "#b5542a", photoMarkerColor: "#b5542a", clusterColor: "#8a3d1c", canvasFilter: "sepia(0.25) saturate(0.9)" },
  markerIcon: desertMarker,
  motif: { pattern: desertMotif, opacity: 0.35 },
  swatch: ["#a84c24", "#2aa1a8", "#faf5ef"],
};
