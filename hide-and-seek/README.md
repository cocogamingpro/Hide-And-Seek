# Hide & Seek

Live-location hide and seek for friends: rooms with a 4-letter code, a live map, a play area the host draws, and a full round with roles, head start, radar pings and tagging.

## How a round works

1. The host sets the play area and the rules (head start, game length, radar interval), then picks seekers by tapping names, or leaves it random.
2. Head start: hiders run and hide. Seekers must stay put. Anyone who drifts more than 25 m adds 30 seconds to the head start.
3. Radar: every few minutes the seekers see all hiders live for 5 seconds and everyone's phone buzzes. The rest of the time hiders are invisible to seekers (and hiders can't see seekers either).
4. A seeker taps Tag within 20 m of a hider to catch them. Caught hiders join the seekers.
5. Seekers win when every hider is caught. Hiders win when the clock runs out.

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

- `server.js` runs Express (serves `public/`) and a WebSocket server. It owns the game state and decides who sees what: `canSee()` is the one place that hides hiders from seekers (except during radar), so hidden positions never reach a seeker's phone. Cards like Glow will plug in there.
- `public/index.html` is the whole client: Leaflet and OpenStreetMap, no build step.
- A phone that locks or loses signal reconnects automatically and keeps its place for 60 seconds.

## Next steps

1. Cards for hiders and seekers (Immunity, Safe Zone, Decoy, Glow and so on), one every 5 minutes
2. Sound cues and a results screen
