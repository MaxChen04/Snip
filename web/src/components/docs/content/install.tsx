import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`

export const install: DocPage = {
  slug: "install",
  title: "Install Snip",
  lede: "Install Snip on your Mac with one command. Then capture your first site and connect your agent.",
  art: docs("unboxing-snip.webp"),
  facts: [
    { label: "Apple silicon, macOS 14 or later", color: "blue" },
    { label: "Node.js 22.18+ or 24.11+", color: "green" },
    { label: "Written for v0.3.1", color: "yellow" },
  ],
  intro:
    "Snip runs on your Mac. The gallery, the API and the capture agent run from one folder, and Snip keeps every capture in that folder. You do not need an account or a server. Snip does not upload your library unless you turn on cloud mode.",
  sections: [
    {
      id: "before-you-start",
      title: "Before you start",
      lede: "Make sure that you have these four items. Setup does not install them.",
      blocks: [
        {
          t: "table",
          head: ["Item", "Requirement", "How to examine"],
          cols: "104px minmax(0,1fr) 232px",
          strong: [0],
          sticker: docs("desk-sticker.webp"),
          rows: [
            ["Mac", "Apple silicon (M1 or later). Intel Macs are not supported.", "Apple menu › About This Mac › Chip"],
            ["macOS", "macOS 14 Sonoma or later.", "Apple menu › About This Mac › macOS"],
            ["Node.js", "22.18 or later on the 22 line, 24.11 or later on the 24 line, or 25 or later. Use the arm64 build.", "Do step 1 on this page."],
            ["Git", "Any version.", ["Run ", { code: "git --version" }, " in Terminal."]],
          ],
        },
      ],
    },
    {
      id: "examine-node",
      step: 1,
      paper: "sky",
      title: "Examine Node.js",
      lede: "Setup stops if your Node.js version is not supported. Do this step before you install.",
      blocks: [
        { t: "actions", items: [["Open ", { b: "Terminal" }, ". Terminal is in ", { b: "Applications › Utilities" }, "."], "Run the two commands below, one at a time."] },
        { t: "terminal", lines: [{ cmd: "node -v" }, { out: "v24.11.1" }, { cmd: "node -p process.arch" }, { out: "arm64" }] },
        { t: "result", text: "The first line is a supported version. The second line is arm64." },
        {
          t: "conditions",
          rows: [
            ["If the version is not supported", "Install the current LTS release from nodejs.org. Then do step 1 again."],
            ["If the second line is x64", "You have the Intel build of Node.js. Install the Apple silicon (arm64) build."],
            ["If Terminal shows “command not found”", "Install Node.js from nodejs.org. Then open a new Terminal window and do step 1 again."],
          ],
        },
      ],
    },
    {
      id: "run-install",
      step: 2,
      paper: "butter",
      title: "Run the install command",
      lede: "This command downloads Snip into a new folder named Snip, then installs it. It can take several minutes.",
      blocks: [
        { t: "actions", items: [["Copy the first line below. Paste it in Terminal and press ", { b: "Return" }, "."], "Wait for the last line. Do not close Terminal before it shows."] },
        {
          t: "terminal",
          lines: [
            { cmd: "git clone https://github.com/MaxChen04/Snip && cd Snip && npm run setup" },
            { gap: true },
            { out: "› Starting on v0.3.1, the newest release." },
            { out: "› Wrote web/.dev.vars and capture/.env with new secrets" },
            { out: "› Installing dependencies (npm ci)" },
            { out: "› Installing the capture browser" },
            { out: "› Migrating the local database" },
            { out: "› Building the web app" },
            { out: "› Installing Snip.app dependencies" },
            { out: "› Building Snip.app" },
            { success: "✓ Snip is set up. Open Snip.app; update it later with `npm run update`." },
          ],
          caption: "Setup prints more lines than this. The lines that start with › show its progress.",
        },
        {
          t: "callout",
          kind: "note",
          label: "What runs",
          text: "The command runs the checkout's own scripts/setup.mjs. To review the supply chain first, clone the repository, read that script and package-lock.json, then run npm run setup from the folder.",
        },
        { t: "result", text: "The last line is ✓ Snip is set up." },
        {
          t: "p",
          size: "small",
          text: [{ b: "To install Snip.app in a different folder, " }, "use ", { code: "npm run setup -- --install-dir <folder>" }, " in place of ", { code: "npm run setup" }, "."],
        },
        { t: "callout", kind: "caution", text: "Do not move or delete the Snip folder. Snip.app runs from this folder, and updates use it." },
      ],
    },
    {
      id: "open-snip",
      step: 3,
      paper: "leaf",
      title: "Open Snip",
      lede: "Setup installs Snip.app in /Applications. If setup cannot write to /Applications, it uses ~/Applications.",
      blocks: [
        { t: "actions", items: [["In Finder, open the ", { b: "Applications" }, " folder."], ["Double-click ", { b: "Snip" }, "."]] },
        { t: "result", text: "The Snip gallery opens. The Snip icon shows in the menu bar." },
        { t: "callout", kind: "note", text: "Setup builds Snip.app on this Mac. For this reason, macOS opens it without a download warning. Apple does not notarize Snip.app." },
        { t: "callout", kind: "caution", text: "Do not copy Snip.app to a different Mac. On each Mac, do steps 1 to 3." },
      ],
    },
    {
      id: "capture-first-site",
      step: 4,
      paper: "sheet",
      title: "Capture your first site",
      lede: "Snip saves each page with its colors, fonts and motion. The capture agent does the work on your Mac.",
      blocks: [
        {
          t: "actions",
          items: [
            ["Type or paste a site’s address in the search bar at the top. For example, ", { b: "linear.app" }, "."],
            ["Press Enter, or select ", { b: "Save page" }, ", to save the page you typed."],
            ["To save more of the site, select ", { b: "Save linked pages" }, " instead. Snip follows the page’s links and saves up to 25 pages. ", { b: "More options" }, " lets you save 10, 50 or 100."],
          ],
        },
        { t: "result", text: "The bottom right of the window shows the progress. Each page shows in your library when it is done." },
      ],
    },
    {
      id: "connect-agent",
      step: 5,
      paper: "bluewash",
      title: "Connect your agent",
      lede: ["Your agent reads your library through the Snip MCP server at ", { code: "http://localhost:5173/mcp" }, ". Snip must be open."],
      blocks: [
        {
          t: "tabs",
          tabs: [
            {
              label: "Claude Code",
              blocks: [
                { t: "actions", items: ["Run this command in Terminal."] },
                { t: "terminal", lines: [{ cmd: "claude mcp add --scope user --transport http snip http://localhost:5173/mcp" }] },
                {
                  t: "actions",
                  start: "B",
                  items: [
                    ["In Claude Code, enter ", { b: "/mcp" }, "."],
                    ["Select ", { b: "snip" }, ". Then select ", { b: "Authenticate" }, "."],
                    ["Your browser opens a consent screen. Click ", { b: "Allow" }, "."],
                  ],
                },
              ],
            },
            {
              label: "Codex",
              blocks: [
                { t: "actions", items: ["Run these two commands in Terminal. The second one opens a consent screen in your browser."] },
                { t: "terminal", lines: [{ cmd: "codex mcp add snip --url http://localhost:5173/mcp" }, { cmd: "codex mcp login snip" }] },
                { t: "actions", start: "B", items: [["Click ", { b: "Allow" }, "."]] },
              ],
            },
            {
              label: "OpenCode",
              blocks: [
                { t: "actions", items: [["Add this to ", { code: "~/.config/opencode/opencode.json" }, ", or to ", { code: "opencode.json" }, " in a project."]] },
                { t: "terminal", title: "opencode.json", lines: [{ out: '{ "mcp": { "snip": { "type": "remote", "url": "http://localhost:5173/mcp" } } }' }] },
                { t: "actions", start: "B", items: ["Run this command. Your browser opens a consent screen.", ["Click ", { b: "Allow" }, "."]] },
                { t: "command", text: "opencode mcp auth snip" },
              ],
            },
            {
              label: "Snip plugin",
              blocks: [
                { t: "p", size: "body", text: "The plugin connects the same server and adds a snip skill that tells your agent which tool answers which request." },
                {
                  t: "terminal",
                  lines: [
                    { out: "# Claude Code" },
                    { cmd: "claude plugin marketplace add MaxChen04/Snip" },
                    { cmd: "claude plugin install snip@snip" },
                    { gap: true },
                    { out: "# Codex" },
                    { cmd: "codex plugin marketplace add MaxChen04/Snip" },
                    { cmd: "codex plugin add snip@snip" },
                    { cmd: "codex mcp login snip" },
                    { gap: true },
                    { out: "# Google Antigravity" },
                    { cmd: "agy plugin install https://github.com/MaxChen04/Snip" },
                  ],
                },
              ],
            },
          ],
        },
        { t: "result", text: "Your agent can use Snip. To test it, ask your agent: “Use Snip to capture linear.app.”" },
        { t: "callout", kind: "note", text: "Only agents on this Mac can use the local address. To connect Claude.ai or another cloud agent, turn on cloud mode first." },
      ],
    },
    {
      id: "examine-install",
      step: 6,
      paper: "butter",
      title: "Examine the install",
      lede: "The doctor examines Node.js, the dependencies, the config files, the capture browser and the connection to Snip. It prints one line for each item.",
      blocks: [
        { t: "actions", items: [["Make sure that Snip is open. Then run this command in the ", { b: "Snip" }, " folder."]] },
        {
          t: "terminal",
          lines: [
            { cmd: "npm run doctor" },
            { gap: true },
            { ok: "Node 24.11.1" },
            { ok: "Dependencies installed" },
            { ok: "web/.dev.vars" },
            { ok: "capture/.env points at http://localhost:5173" },
            { ok: "The Worker accepts the capture token" },
            { ok: "Capture browser installed" },
            { gap: true },
            { summary: "All good." },
          ],
        },
        { t: "result", text: "Each line starts with ✓. The last line is All good. Snip is installed." },
        {
          t: "conditions",
          rows: [
            ["If a line starts with ✗", ["Do the fix that shows on the line below it. Then run ", { code: "npm run doctor" }, " again."]],
            ["If a line starts with !", "Read the line below it. “Nothing is answering” means that Snip is not open. Open Snip, then run the doctor again."],
          ],
        },
      ],
    },
    {
      id: "update",
      title: "Update Snip",
      lede: "Snip tells you when a new release is out. Use one of these two methods to update.",
      blocks: [
        {
          t: "cards",
          cols: 2,
          items: [
            { label: "In Snip", text: ["When Snip shows ", { b: "Update Snip to vX.Y.Z…" }, ", select it. Then select ", { b: "Update now" }, ". Terminal opens and runs the update."] },
            { label: "In Terminal", text: "In the Snip folder, run this command:", command: "npm run update" },
          ],
        },
        { t: "result", text: "Snip finishes active captures, moves to the newest release, backs up and migrates your library, and rebuilds the app. Your config and your library stay." },
        {
          t: "p",
          size: "small",
          text: [{ b: "If you use Terminal to run Snip, " }, "stop ", { code: "npm run dev" }, " and ", { code: "npm run capture" }, " before you update."],
        },
      ],
    },
    {
      id: "troubleshooting",
      title: "If something goes wrong",
      lede: "Find the message that you see. Then do the action in the same row.",
      blocks: [
        {
          t: "table",
          head: ["If you see", "Do this"],
          cols: "280px minmax(0,1fr)",
          code: [0],
          rows: [
            ["✗ Node 20.11.1 is not supported.", ["Install Node.js 22.18 or later on the 22 line, or 24.11 or later on the 24 line. Then run ", { code: "npm run setup" }, " again."]],
            ["zsh: command not found: node", "Install Node.js from nodejs.org. Open a new Terminal window. Then do step 1 again."],
            [[{ b: "A dialog asks you to install the command line developer tools." }], "Click Install. When the install is complete, run the install command again."],
            ["✗ A terminal npm run dev or npm run capture is still running…", ["Stop it with Control-C. Then run ", { code: "npm run setup" }, " again."]],
            ["✗ Building Snip.app failed. Fix the error above…", ["Read the error above the ✗ line and fix it. Then run ", { code: "npm run setup" }, " again. Setup keeps your config files."]],
            [[{ b: "Captures stay in the queue." }], ["Open Snip. If you run Snip from Terminal, run ", { code: "npm run capture" }, " in a second window."]],
          ],
        },
        { t: "p", size: "small", text: ["If the problem continues, open an issue on GitHub. Include the output of ", { code: "npm run doctor" }, "."] },
      ],
    },
  ],
  next: [
    { slug: "use", title: "Use Snip", text: "Capture whole sites, inspect their styles and hand exact references to your agent.", art: docs("next-use.webp"), paper: "butter" },
    { slug: "connect", title: "Connect your agent", text: "Add Snip to Claude Code, Codex, OpenCode, Cursor or Claude.ai.", art: docs("next-connect.webp"), paper: "sheet" },
    { slug: "cloud", title: "Cloud mode", text: "Read your library on other devices from your own Cloudflare account.", art: docs("next-cloud.webp"), paper: "sky" },
  ],
}
