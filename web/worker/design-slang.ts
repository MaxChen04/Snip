// Informal design words and what they look like. CLIP reads words literally ("poppy" finds poppies, "loud" is a sound),
// so before an image search each of these is replaced by a plain visual description, and the description becomes the
// result's reason ("looks: vibrant, saturated"). Only words whose everyday meaning isn't visual belong here: CLIP
// already reads "bold", "warm" or "elegant" as looks, and replacing them made results worse. Plain data: add a word
// with two or three things you would see on the page.

export const DESIGN_SLANG: Record<string, string[]> = {
  poppy: ["vibrant", "saturated", "bold colours"],
  punchy: ["bold colours", "big type", "high contrast"],
  loud: ["bright saturated colours", "oversized bold type"],
  clean: ["minimal", "lots of white space", "simple layout"],
  sleek: ["minimal", "dark", "polished"],
  airy: ["lots of white space", "light background"],
  techy: ["dark background", "futuristic", "code and data"],
  moody: ["dark", "low light", "dramatic contrast"],
  playful: ["colourful illustrations", "rounded shapes"],
  fun: ["colourful", "playful illustrations"],
  cute: ["pastel colours", "rounded shapes", "friendly illustrations"],
  quirky: ["unusual layout", "colourful", "hand-drawn"],
  funky: ["unusual colours", "retro shapes"],
  corporate: ["professional", "blue", "business photos"],
  premium: ["dark", "serif type", "minimal", "elegant"],
  edgy: ["brutalist", "high contrast", "raw layout"],
  grungy: ["textured", "dark", "distressed type"],
  cozy: ["warm colours", "cream background", "soft"],
  fresh: ["bright", "light", "green accents"],
  busy: ["dense layout", "lots of content"],
}
