# Frontend

- [Live Sepolia app](rc1-dashboard/README.md#live-sepolia) (`rc1-dashboard/live/`) reads the LIVE-02 deployment on
  Ethereum Sepolia through the SDK. It prepares exact wallet approvals and Hook A / Hook B trades and recycles. Install
  `sdk` first, then run `npm --prefix frontend/rc1-dashboard/live ci` and `npm --prefix frontend/rc1-dashboard/live run dev`.
- [RC1 dashboard](rc1-dashboard/README.md) is a read-only static replay of a recorded local RC1 run. Check it with
  `node frontend/rc1-dashboard/check.mjs` from the repository root.
- [Website](website/README.md) builds with Vite. Its demo reads the same RC1 recording. From the root, run
  `npm --prefix frontend/website ci`, then `npm --prefix frontend/website run build`.

Only the live app shows on-chain data; the dashboard replay and the website present recorded RC1 test-token data.
Vercel settings for the website and for the combined replay/live dashboard are in [Vercel readiness](../docs/web01/VERCEL.md). New trades use the accepted ROUTER-02 replacement router and hooks; the legacy hooks remain for settlement and recovery.
Status and evidence are in [Status](../docs/STATUS.md).

To preview the dashboard locally, run `python3 -m http.server 8764 --bind 127.0.0.1 --directory frontend/rc1-dashboard`.
The website's local preview uses port 4175.
