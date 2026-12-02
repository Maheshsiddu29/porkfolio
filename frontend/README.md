# Frontend

- [RC1 dashboard](rc1-dashboard/README.md) is a read-only static replay. Check it with `node frontend/rc1-dashboard/check.mjs` from the repository root.
- [Website](website/README.md) builds with Vite. Its demo reads the same RC1 recording. From the root, run `npm --prefix frontend/website ci`, then `npm --prefix frontend/website run build`.

Both applications present RC1 test-token data. The RC2 release status and evidence are in [Status](../docs/STATUS.md).

To preview the dashboard locally, run `python3 -m http.server 8764 --bind 127.0.0.1 --directory frontend/rc1-dashboard`. The website's local preview uses port 4175.
