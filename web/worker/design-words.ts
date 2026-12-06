import { DESIGN_SLANG } from "./design-slang"

// Words that describe how a page looks rather than what it is about. A query made of them is routed to the
// retrievers that see the page (its screenshot) instead of the ones that read it; see search-route.ts.
// Plain data: add a word to the group it belongs to. Words that are just as often a topic ("design", "type",
// "font", "photography") are left out on purpose, so "design tool pricing" stays a text query.

export const DESIGN_WORDS: Record<string, string[]> = {
  colour: [
    "red", "orange", "yellow", "green", "blue", "purple", "violet", "pink", "magenta", "teal", "cyan", "navy", "beige", "cream",
    "brown", "black", "white", "grey", "gray", "gold", "silver", "neon", "pastel", "pastels", "monochrome", "monochromatic",
    "colourful", "colorful", "colour", "color", "colours", "colors", "vibrant", "saturated", "desaturated", "muted", "earthy", "warm", "cool",
  ],
  tone: ["dark", "light", "bright", "moody", "contrast", "contrasty", "glowing", "glow", "shadow", "shadows"],
  style: [
    "minimal", "minimalist", "minimalism", "clean", "brutalist", "brutalism", "retro", "vintage", "playful", "elegant", "bold", "loud",
    "corporate", "techy", "futuristic", "organic", "geometric", "editorial", "luxurious", "luxury", "premium", "cute", "whimsical",
    "flat", "skeuomorphic", "glassmorphism", "glass", "gradient", "gradients", "serif", "sans", "monospace", "illustration",
    "illustrations", "illustrated", "doodle", "doodles", "hand", "drawn", "3d", "rendered", "animated", "whitespace", "spacious",
    "airy", "dense", "busy", "cluttered", "sleek", "polished", "grungy", "quirky", "fun", "funky", "soft", "rounded", "sharp",
    "oversized", "chunky", "thin", "poppy", "punchy", "striking", "calm", "serene", "aesthetic", "vibe", "vibes", "look", "looks",
    "looking", "feel", "bleed", "hero", "photographic",
  ],
  layout: ["grid", "cards", "card", "split", "asymmetric", "centered", "centred", "masonry", "bento"],
}

export const DESIGN_WORD_SET = new Set([...Object.values(DESIGN_WORDS).flat(), ...Object.keys(DESIGN_SLANG)])
