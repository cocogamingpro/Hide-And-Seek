# Hide & Seek

Live-location hide and seek for friends. This first slice has rooms with a 4-letter code, everyone's live position on a map, and a play area the host sets (with an out-of-bounds warning).

## Run it locally

    npm install
    npm start

Open http://localhost:3000. Phones need HTTPS to share GPS, so test with friends on Render (below).

## Put it on GitHub

Create a repo and upload everything in this folder. Keep the `public` folder as it is, and don't upload `node_modules`.

## Deploy on Render

1. In the Render dashboard choose New, then Web Service, and pick your repo.
2. Runtime: Node. Build command: `npm install`. Start command: `npm start`.
3. Open the Render URL on every phone and allow location.

The free plan sleeps after a while without traffic (the first load then takes about a minute). Rooms live in server memory, so a restart ends any running game.

## How it works

- `server.js` runs Express (serves `public/`) and a WebSocket server. It decides who sees what: `canSee()` is the one place where radar pings and glow will plug in, so hidden positions never reach a seeker's phone.
- `public/index.html` is the whole client: Leaflet and OpenStreetMap, no build step.
- A phone that locks or loses signal reconnects automatically and keeps its place for 60 seconds.

## Next steps

1. Roles (random or chosen seekers), start countdown, head-start penalty
2. Radar pings every 5 minutes
3. Cards
