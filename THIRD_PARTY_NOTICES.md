# Third-party notices

Snip includes the following third-party material. Each keeps its own license; Snip's license (Apache 2.0 + Commons Clause) does not apply to it.

## Example screenshots

The screenshots in `web/public/site/` (the sprite sheets `atlas.webp` and `atlas-sections.webp`, `demo-preview.webp`, `watch-poster.webp` and `watch-poster.avif`, and the app screenshots under `web/public/site/docs/`) and the README screenshots and recordings in `docs/media/` show third-party websites (including linear.app, mistral.ai, vercel.com, stripe.com, raycast.com and resend.com). They appear on the public site and in the README only to illustrate what a capture looks like. The designs, content and trademarks shown belong to their owners and are **not** licensed under Snip's license. Don't reuse them. If you own one of these sites and want it removed, open an issue.

Your own captures are copies of other people's websites too. Snip stores them privately for your reference; check a site's terms before you share or republish anything you capture.

## Fonts

| Font | Where | Source | License |
| --- | --- | --- | --- |
| Inter (variable, latin subset) | `web/src/cloud-library/fonts/InterVariable-latin.woff2` | https://github.com/rsms/inter | SIL Open Font License 1.1 |
| General Sans (variable) | `web/public/site/fonts/GeneralSans-Variable.woff2` | https://www.fontshare.com/fonts/general-sans (Indian Type Foundry) | ITF Free Font License, unmodified; text at `web/public/site/fonts/GeneralSans-ITF-FFL.txt` |
| Bricolage Grotesque (variable, latin) | `web/public/site/fonts/BricolageGrotesque-Variable.woff2` | https://github.com/googlefonts/bricolage (Google Fonts latin build) | SIL Open Font License 1.1; text at `web/public/site/fonts/BricolageGrotesque-OFL.txt` |
| JetBrains Mono (variable, latin) | `web/public/site/fonts/JetBrainsMono-Variable.woff2` | https://github.com/JetBrains/JetBrainsMono (Google Fonts latin build) | SIL Open Font License 1.1; text at `web/public/site/fonts/JetBrainsMono-OFL.txt` |

The Cloud library window bundles Inter locally so it loads no remote content. The full license text is at `web/src/cloud-library/fonts/Inter-OFL.txt`. The rest of the app loads Inter from Google Fonts at runtime. The public site (`usesnip.dev`) loads only the three fonts above, from `/site/fonts/` on its own origin.

## Code and design guidance

| Component | Where | Source | License |
| --- | --- | --- | --- |
| shadcn/ui | `web/src/components/ui/` (generated components) | https://github.com/shadcn-ui/ui | MIT |
| SortUI | `web/src/components/ui/`, theme in `web/src/index.css` | https://github.com/sortui/ui | MIT |
| tactile-design skill | `.agents/skills/tactile-design/` | https://github.com/kosta4a/tactile-design | MIT |

npm dependencies are not vendored; their licenses ship with each package in `node_modules`.

### shadcn/ui

```
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### SortUI

```
MIT License

Copyright (c) 2026 SortUI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### tactile-design

```
MIT License

Copyright (c) 2026 the tactile-design authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
