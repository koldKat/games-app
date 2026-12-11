const path = require("node:path");
const { setPublicSecurityHeaders, sendJson } = require("./responses");

const messages = [
  "The quest marker led you straight to a wall. It seems very confident about it.",
  "That cartridge slot is empty. The dust is doing a great job, though.",
  "The minimap insists there’s a door here. We have checked the wall twice.",
  "This page went looking for a save point. It forgot to save its address.",
  "You found a secret room. The decorator hasn’t unlocked it yet.",
  "The tutorial said to go left. Somewhere, a tutorial writer is very sorry.",
  "The loading screen hit 100%. The page decided to stay in character select.",
  "The cat sat on the fast-travel controls. This was the result.",
  "The page dropped out of co-op. The rest of the party is back at the Kat·a·log.",
  "This waypoint was marked by an NPC who gives famously bad directions.",
];

function isDocumentRequest(request, pathname) {
  if (!["GET", "HEAD"].includes(request.method)) return false;
  const destination = request.headers["sec-fetch-dest"];
  if (destination) return ["document", "frame", "iframe"].includes(destination);
  const extension = path.extname(pathname);
  return /\btext\/html\b/i.test(request.headers.accept || "") || !extension || extension === ".html";
}

function sendNotFoundPage(request, response) {
  setPublicSecurityHeaders(response);
  response.writeHead(404, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
  });
  const message = messages[Math.floor(Math.random() * messages.length)];
  response.end(request.method === "HEAD" ? undefined : `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found | Game Kat·a·log</title><link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="/css/not-found.css"></head>
<body><main>
<img class="error-art" src="/assets/lost-in-the-arcade.webp" width="960" height="540" alt="A cat checking an upside-down map in a dimly lit arcade">
<p class="error-code">404 · Page not found</p><h1>You’ve wandered off the minimap</h1>
<p class="error-message">${message}</p><a href="/">← Back to GameKat</a></main></body></html>`);
}

function sendNotFound(request, response, pathname) {
  if (!pathname.startsWith("/api/") && isDocumentRequest(request, pathname)) {
    return sendNotFoundPage(request, response);
  }
  return sendJson(response, 404, { error: "Not found." });
}

module.exports = { sendNotFound, sendNotFoundPage };
