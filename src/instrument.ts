// src/instrument.ts
//
// Imported by src/index.ts right after "dotenv/config". ES modules run in
// import order, so Sentry starts here before auth, database and routes load.
// (A Sentry.init call in the body of index.ts would only run after all of
// its imports had loaded.)
import { initSentry } from "./lib/sentry";

initSentry();
