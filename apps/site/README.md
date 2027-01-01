# ProcessRig product site

From the repository root, install dependencies with `npm ci` and start the product site.

```sh
npm run dev:site
```

Open http://127.0.0.1:4176. The factory bots, guided workspace tour, and interactive demos use sample data and run in the browser. Scroll selects the workspace chapter. Each chapter loops while visible. On short mobile viewports the workspace examples cycle automatically to leave room for the page. The product guide lives in `scene-data.js` and the separate workspace gallery shows actual BlackArc screenshots.

The standalone [motion examples](http://127.0.0.1:4176/workshop-motion.html) are part of the same build. The factory bots use SVG. The workspace examples animate HTML with sample data. Both loop automatically, with pause and reduced-motion support.

Build the site with `npm run build:site`. Serve the contents of `apps/site/dist` from a static host. The product site and the self-hosted ProcessRig workspace have separate builds.
