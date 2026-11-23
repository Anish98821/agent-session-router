# Docs screenshots

The images in `docs/assets/shots/` are the real built web UI, captured in headless Chrome against `demo-server.mjs`: fixture sessions in place of the router API, and scripted terminal output. No agent runs, and nothing from your machine or account appears.

```bash
npm run build                                 # the UI being captured is public/
node scripts/docs-shots/demo-server.mjs &     # :4800
node scripts/docs-shots/shoot.mjs             # CHROME_PATH=... if Chrome is elsewhere
```

Re-run whenever the UI changes.
