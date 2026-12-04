# Porkfolio public website

A standalone marketing app built with Vite, semantic HTML, native controls and CSS. Its production output is a static directory. The page, recorded figures, stage controls and FAQ work without JavaScript. The hero and shared footer show the same coin drop. Either pause control stops both pigs and the background. Reduced-motion preferences keep the page still.

## Local preview

Use Node 22.12 or later. From this directory:

```sh
npm ci
npm run build
npm run preview
```

Open http://127.0.0.1:4175/. For development with live reload, use `npm run dev` instead.

## Hosted build

Vercel uses `vercel.json` and Node 22. Set `DASHBOARD_URL` to the public dashboard origin before a hosted build. A Vercel build without that variable fails instead of linking to `127.0.0.1`. The dashboard project serves the RC1 replay at `/` and Live Sepolia at `/live/`. Steps and the preview checklist are in [Vercel readiness](../../docs/web01/VERCEL.md).

## Dashboard destination

Copy `.env.example` to `.env.local` and set `DASHBOARD_URL` to the dashboard application's base URL. Restart the development server or rebuild after changing it. The local default is http://127.0.0.1:8764/. To run that dashboard separately, from this directory:

```sh
python3 -m http.server 8764 --bind 127.0.0.1 --directory ../rc1-dashboard
```

## Data and design

The demo is an RC1 recording. The build reads the private local recording in `../rc1-dashboard/data/demo_run.json` using the dashboard's lossless parser, accounting model and token formatter. Only selected stage summaries ship in the HTML. Quotes are shown at USDC cost. TEST WETH is never converted or added. The recall stage includes income from the simulated vault mint.

The page components are in `src/components.js`. Tokens and layouts are in `src/site.css`. The mark and licensed Google Sans Flex font follow the dashboard. The original rose sculpture was rendered locally. Three transparent WebP layers let the pig react to the coin while the pedestal stays still. The two instances reuse the same cached images and CSS keyframes.

## Validation

```sh
npm run lint
npm test
npm run build
```
