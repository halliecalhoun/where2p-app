# Where2P

Where2P helps you find a public restroom while you are out. Search for a city or address, or use your current location. Matching places show up in a list and on a map. Filters narrow that list and the map to accessible, gender-neutral, changing-table, and driver-friendly listings, and a Saved chip shows places you kept on this device. Open now does the same, using Google Places hours when a key is set and a listing can be matched, and OpenStreetMap hours otherwise. You can read reviews and leave your own.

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
- [OpenStreetMap Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) for opening hours and driver-friendly places, parsed with [opening_hours](https://github.com/opening-hours/opening_hours.js)
- [Google Places API (New)](https://developers.google.com/maps/documentation/places/web-service/op-overview) for opening hours when a local key is set. OpenStreetMap stays the fallback.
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

Door codes live at `codes/refuge-<id>`, one record per restroom, separate from the review list so loading reviews does not download codes. The record is `text` (1–60 characters, letters, numbers, spaces, and `#*+,:'-`), `name` (1–80), `updatedAt`, `works`, `fails`, `lastWorkAt`, and `lastFailAt`. A new code starts at zero votes. Replacing it requires a newer `updatedAt` and resets the counters. A vote may only add 1 to `works` or `fails`. The parent `codes` path is not readable. Version 1.3 also keeps a history at `codeHistory/refuge-<id>/<id>` (and `user-<id>` for community restrooms) with `text`, `name`, `createdAt`, `works`, `fails`, `lastWorkAt`, and `lastFailAt`. That node is create-only. A vote may only add 1. The old `codes` record is still shown, so nothing already saved disappears. The most-confirmed working code stays on top until Didn't-work votes overtake it or a newer code gets more Worked votes. A code shows "Confirmed by N people" once `works` is at least 3 and greater than `fails`. Newer codes show "New, unconfirmed". The same 30 second wait, report, and block still apply. `npm run test:codes` checks the text rules, the stale-code logic, history order, and codes copied from listing notes. `npm run test:rules` checks the database rules, including codes and the new nodes.

Helpful votes live at `helpful/refuge-<id>/<reviewId>`, next to the review list and not inside the review record, so an existing review write of `{ name, rating, review }` is unchanged. The record is only `count`. The first vote creates it at 1. Later votes may only add 1. A device stores the reviews it has marked and waits two seconds between votes. The parent `helpful` path is not readable. `npm run test:votes` checks that client logic. Publish `database.rules.json` before helpful votes will save. Do not deploy those rules until they are approved. Until then, marking a review helpful fails and the count stays unchanged.

Publish `database.rules.json` in either of these ways:

1. Firebase Console > project `where2p-e3170` > Realtime Database > Rules. Paste the file, then click Publish.
2. From this folder, logged in to an account that can deploy that project:

```bash
npx firebase-tools deploy --only database
```

`firebase.json` points the CLI at `database.rules.json`. `.firebaserc` sets the default project to `where2p-e3170`.

`npm run test:rules` starts the Realtime Database emulator and checks that a valid review write succeeds and that an overwrite, a delete, and an extra field are rejected. It also checks that a report can be created and cannot be read, updated, or deleted, and that a helpful vote can only start at 1 and then increase by 1. It checks the 1.3 nodes too: code history, community restrooms, user reviews, closure counts, cleanliness, and easy parking. Those rules are additive. The existing `refuge-` checks are unchanged. Do not deploy `database.rules.json` until that change is approved. Do not deploy to any project other than `where2p-e3170`.

`npm run test:hours` checks the hours matcher, the Open now rules, Google Places matching, the driver-friendly query, and the vendored opening-hours scripts. `npm run test:community` checks added restrooms, closed reports, cleanliness, saved spots, and geohash cells.

### Hours

Refuge listings do not include hours. Google Places API (New) is the primary source when a key is set. Where2P asks Places only for restrooms on screen, matches the same name within 250 meters, and requests only `places.displayName`, `places.location`, `places.regularOpeningHours`, and `places.currentOpeningHours`. A result is cached on the device for about 7 days, including a confirmed miss, so repeat searches stay inside the free monthly credit. With no key, or when Places has no match, OpenStreetMap is the fallback.

After each search, Where2P sends one Overpass query for every `opening_hours` tag in a box around those results, then matches on the device. The query goes to the free continental extract at ovp.dresel.systems that covers the search point. If that response fails or times out, the same query goes to overpass-api.de. A listing matches the same name or brand within 250 meters. A listing that is only named as a restroom can match a public toilet within 50 meters. An empty result or an error is not cached. The details view shows the schedule or "Hours unknown." A card that has hours names the source. Google hours include the "Powered by Google" line Google requires. OpenStreetMap hours link to the OpenStreetMap copyright page.

Open now hides places that are known to be closed and keeps places whose hours are unknown, labeled "Hours unknown." OSM is missing hours for a lot of these listings, and hiding them would often empty the list. "Hide unknown hours" appears while Open now is on if you only want places confirmed open. The clock is the restroom's time zone, not the phone's.

#### Places API key

There is no key in git. Copy `js/config.local.example.js` to `js/config.local.js` (that file is gitignored) and set `places.apiKey`. `index.html` loads it after `js/config.js`. Until the file exists, the browser request for it fails and hours stay on OpenStreetMap, which is the same behavior as 1.2. Never commit a key.

Create the key in Google Cloud:

1. Enable only **Places API (New)** on the project. Leave the other Places and Maps APIs off.
2. Create an API key. Google allows one application restriction per key, so use two keys if both the site and the iOS app should call Places.
   - Website key: HTTP referrer `https://halliecalhoun.github.io/where2p-app/*`. Add `http://localhost:*/*` only while you test.
   - iOS key: iOS app bundle `com.where2p.where2p`. The app sends that bundle id on the Places request when it runs inside the iOS shell.
3. Put the key you need in `js/config.local.js`. Do not paste it into `js/config.js`.

### Driver friendly, saved spots, and community listings

A second Overpass query in the same search box loads fuel stations and truck stops that have toilets, plus `opening_hours=24/7` places with toilets. Those are merged with the Refuge list. A nearby listing with the same name is marked driver friendly instead of being shown twice. The Driver friendly chip filters to those places and logs `filter_toggle` with `filter_name` `driver_friendly`.

The review form has an optional Easy parking checkbox. It does not change the review record. It adds 1 to `easyParking/<refuge-or-user-id>`, once per device. The card shows an Easy parking badge once the count is at least 1.

The heart on a card saves that restroom in `localStorage` only. The Saved chip lists those places and logs `filter_toggle` with `filter_name` `saved`, plus `save_spot`.

Add a missing restroom pins a spot on the map. The form takes a name, an optional address and notes, and accessible, gender-neutral, changing-table, and driver-friendly flags. It is stored at `userRestrooms/<geohash>/<user-id>` and is create-only. Name, address, and notes reject links. Latitude and longitude have to be in range. This device waits 30 seconds between adds. The card says "Added by the community". Reviews, helpful votes, door codes, reports, closure counts, and cleanliness for that place use the `user-` prefix (`userReviews`, `userHelpful`, `userReports`, and the shared history and count nodes). The root `refuge-` rules are not loosened. A path that is only `user-…` at the database root is still rejected.

Closed or gone? is in the More menu on each card. `closures/<id>` stores `closed`, `here`, `lastClosedAt`, and `lastHereAt`. Each vote adds exactly 1, once per device. After 3 closed reports with no newer Still here vote, the card shows Reported closed and sorts to the bottom. Still here clears that badge without deleting the counts.

Cleanliness is a 1 to 5 tap in the same menu, once per device per restroom. `cleanliness/<id>` stores `sum` and `count`. The card shows the average, such as "4.3 clean, 12 ratings", once there are at least 3 ratings.

### iOS analytics

The iOS app logs `search` (`method` `address` or `current_location`), `restroom_view`, `get_directions`, `filter_toggle` (`filter_name`, including `driver_friendly` and `saved`), `code_view`, `code_submit`, `code_vote`, `review_upvote`, `restroom_add`, `report_closed`, `still_here`, `clean_rating`, and `save_spot`, plus Firebase screen and session events. It uses project `where2p-e3170` only. There is no advertising identifier and no App Tracking Transparency prompt. The website build does not call analytics. Setup for the iOS config file is in [docs/APP_STORE.md](docs/APP_STORE.md). Door-code text, review text, and the Places key are not sent as event parameters.

Nothing else needs to be filled in before the site works. The old Google Maps key no longer returns results because billing is not enabled on that Cloud project. The Yelp API cannot be called from a GitHub Pages site, and the token that used to be hardcoded in `js/app.js` was still accepted by Yelp, so it should be revoked in the [Yelp developer dashboard](https://www.yelp.com/developers/v3/manage_app).

## Authors

Jake Dudum, Darryl Tolentino, Hallie Calhoun, and Adrienne Liu.
