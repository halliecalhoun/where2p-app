# Where2P

Where2P helps you find a public restroom while you are out. Search for a city or address, or use your current location. Matching places show up in a list and on a map. Filters narrow that list and the map to accessible, gender-neutral, and changing-table listings. Open now does the same, using OpenStreetMap hours when a listing can be matched. You can read reviews and leave your own.

![Where2P listing restrooms near Austin, with the same places marked on a map](images/screenshot.png)

Live site: [https://halliecalhoun.github.io/where2p-app/](https://halliecalhoun.github.io/where2p-app/)

GitHub Pages publishes the `master` branch from the repository root. There is no build step for the website. The iOS app is a Capacitor project in `ios/` and is documented in [docs/APP_STORE.md](docs/APP_STORE.md). `npm run build:web` copies this site into `www/` for that app. It does not move the files Pages serves.

## Run it locally

From this folder, start any static file server:

```bash
python3 -m http.server 8080
```

Open [http://localhost:8080](http://localhost:8080). Search works right away. "Use my location" needs a browser that can share your location. `localhost` counts as a secure page, so that button works there too.

## Tech stack

- HTML, CSS, and JavaScript, with no framework and no build
- [Leaflet](https://leafletjs.com/) and [OpenStreetMap](https://www.openstreetmap.org/copyright) for the map
- [Refuge Restrooms](https://www.refugerestrooms.org/) for the restroom listings
- [Nominatim](https://nominatim.openstreetmap.org/) to turn a city or address into coordinates, with [Photon](https://photon.komoot.io/) if Nominatim does not answer
- [Firebase Realtime Database](https://firebase.google.com/docs/database) for reviews
- [OpenStreetMap Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) for opening hours, parsed with [opening_hours](https://github.com/opening-hours/opening_hours.js)
- Firebase Analytics on iOS only, through `@capacitor-firebase/analytics`. The website does not send analytics events.

Listings are community-submitted, so names and notes vary in quality. Refuge Restrooms and OpenStreetMap both need to be credited, which the page already does.

## Reviews and API keys

The map and the restroom list do not need an API key.

Reviews use the Firebase project `where2p-e3170`. Its web config lives in `js/config.js`. Those values identify the client app. They are not server secrets. Who can read and write is decided by Realtime Database rules, in `database.rules.json`. The database is in `us-central1` and is empty. Reviews can be saved after the rules below are published.

### Publish the review rules

The app reads one path per restroom, `refuge-<id>` (`reviewPath` in `js/app.js`). A new review is a `push()` under that path with exactly three fields:

- `name`: string, 1–80 characters
- `rating`: one of the form's option strings, `"0.5"` through `"5"` in half-star steps (the select value, not a number)
- `review`: string, 1–1000 characters

The rules allow a public read of those `refuge-*` paths and a write only when it creates a new review with those fields (`!data.exists()`). There is no timestamp and no restroom id on the review record. The restroom id is the path key. Clients cannot update or delete a review, and they cannot add fields.

Reports live at `reports/<id>`. A report is create-only, with `restroomId` (the `refuge-…` key), `reviewId`, `createdAt` (a number), and an optional `reason` of at most 200 characters. A door-code report uses the same path with `reviewId` set to `door-code`. Nothing under `reports` is publicly readable. Clients cannot update or delete a report. Republish `database.rules.json` in the Firebase console after that file changes. Admin access in the console can still read reports and remove a review or a code.

Door codes live at `codes/refuge-<id>`, one record per restroom, separate from the review list so loading reviews does not download codes. The record is `text` (1–60 characters, letters, numbers, spaces, and `#*+,:'-`), `name` (1–80), `updatedAt`, `works`, `fails`, `lastWorkAt`, and `lastFailAt`. A new code starts at zero votes. Replacing it requires a newer `updatedAt` and resets the counters. A vote may only add 1 to `works` or `fails`. The parent `codes` path is not readable. `npm run test:codes` checks the text rules and the stale-code logic. `npm run test:rules` checks the database rules, including codes.

Helpful votes live at `helpful/refuge-<id>/<reviewId>`, next to the review list and not inside the review record, so an existing review write of `{ name, rating, review }` is unchanged. The record is only `count`. The first vote creates it at 1. Later votes may only add 1. A device stores the reviews it has marked and waits two seconds between votes. The parent `helpful` path is not readable. `npm run test:votes` checks that client logic. Publish `database.rules.json` before helpful votes will save. Do not deploy those rules until they are approved. Until then, marking a review helpful fails and the count stays unchanged.

Publish `database.rules.json` in either of these ways:

1. Firebase Console > project `where2p-e3170` > Realtime Database > Rules. Paste the file, then click Publish.
2. From this folder, logged in to an account that can deploy that project:

```bash
npx firebase-tools deploy --only database
```

`firebase.json` points the CLI at `database.rules.json`. `.firebaserc` sets the default project to `where2p-e3170`.

`npm run test:rules` starts the Realtime Database emulator and checks that a valid review write succeeds and that an overwrite, a delete, and an extra field are rejected. It also checks that a report can be created and cannot be read, updated, or deleted, and that a helpful vote can only start at 1 and then increase by 1.

`npm run test:hours` checks the hours matcher, the Open now rules, and the vendored opening-hours scripts.

### Hours

Refuge listings do not include hours. After each search, Where2P sends one Overpass query for every `opening_hours` tag in a box around those results, then matches on the device. The query goes to the free continental extract at ovp.dresel.systems that covers the search point. If that response fails or times out, the same query goes to overpass-api.de. A listing matches the same name or brand within 250 meters. A listing that is only named as a restroom can match a public toilet within 50 meters. An empty result or an error is not cached. The details view shows the schedule or "Hours unknown."

Open now hides places that are known to be closed and keeps places whose hours are unknown, labeled "Hours unknown." OSM is missing hours for a lot of these listings, and hiding them would often empty the list. "Hide unknown hours" appears while Open now is on if you only want places confirmed open. The clock is the restroom's time zone, not the phone's.

### iOS analytics

The iOS app logs `search` (`method` `address` or `current_location`), `restroom_view`, `get_directions`, `filter_toggle` (`filter_name`), `code_view`, `code_submit`, `code_vote`, and `review_upvote`, plus Firebase screen and session events. It uses project `where2p-e3170` only. There is no advertising identifier and no App Tracking Transparency prompt. The website build does not call analytics. Setup for the iOS config file is in [docs/APP_STORE.md](docs/APP_STORE.md).

Nothing else needs to be filled in before the site works. The old Google Maps key no longer returns results because billing is not enabled on that Cloud project. The Yelp API cannot be called from a GitHub Pages site, and the token that used to be hardcoded in `js/app.js` was still accepted by Yelp, so it should be revoked in the [Yelp developer dashboard](https://www.yelp.com/developers/v3/manage_app).

## Authors

Jake Dudum, Darryl Tolentino, Hallie Calhoun, and Adrienne Liu.
