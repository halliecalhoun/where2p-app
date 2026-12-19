# Ship Where2P on the App Store

The iOS app is a Capacitor 8 shell around this site. GitHub Pages still publishes the repository root on `master`. Nothing in `ios/` is required for the website. The site is copied into `www/` by `npm run build:web`, and `npx cap sync` copies `www/` into the Xcode project. Do not move `index.html` out of the root.

This was put together without a Mac. Xcode was not run, the app was not signed, and it was not uploaded. The website, the copy step, and the App Store screenshot sizes were checked in a browser. The permission dialog, status bar, splash screen, and safe-area layout still need a simulator or a phone.

## What you open

Capacitor 8 uses Swift Package Manager here, not CocoaPods. There is no `App.xcworkspace` and no `pod install`.

Open `ios/App/App.xcodeproj`. The scheme is **App**. The name on the home screen is **Where2P**.

| Setting | Value |
| --- | --- |
| Bundle id | `com.where2p.where2p` |
| Display name | Where2P |
| Deployment target | iOS 15.0 |
| Devices | iPhone only |
| Version | 1.2 (build 6) |
| Signing | Automatic, no team set |

## 1. Tools

- An Apple Developer Program membership.
- Xcode, current enough to archive an iOS 15 app. Open Xcode once and accept the license.
- Node.js 22 or newer, for the sync step below. The Pages site does not need Node.

## 2. Bundle id and display name

`com.where2p.where2p` is the App ID registered in the Apple Developer account and attached to the existing App Store Connect record named Where2P. These three have to match:

1. `appId` in `capacitor.config.js`
2. The App target in Xcode: **Signing & Capabilities**, Bundle Identifier
3. The App ID already registered at [developer.apple.com/account/resources/identifiers](https://developer.apple.com/account/resources/identifiers/list)

`npx cap sync` does not rewrite the bundle id inside an existing Xcode project.

The display name is `appName` in `capacitor.config.js` and `CFBundleDisplayName` in `ios/App/App/Info.plist`. `npm run cap:sync` sets the plist name back to Where2P. The App Store name is separate and can be the same 30-character string, `Where2P`.

The project targets iPhone only (`TARGETED_DEVICE_FAMILY = 1` on the App target, Debug and Release). It still runs on iPad as an iPhone app. To ship a native iPad layout, set that build setting to `1,2` and add a 13-inch iPad screenshot in App Store Connect (2064 × 2752).

## 3. Sync the web app into Xcode

The files Xcode serves are generated and gitignored (`ios/App/App/public` and `ios/App/App/capacitor.config.json`). A fresh clone will not run until you sync.

```bash
npm install
npm run cap:sync
```

`cap:sync` copies the site, including the current `js/config.js` for the `where2p-e3170` Realtime Database, refreshes the Swift package list, and re-applies the location and export keys in `Info.plist`. `scripts/copy-web.mjs` stops if that config file is not the `where2p-e3170` web config. After any change to HTML, CSS, or JS, run it again before you archive. The installed app does not load the GitHub Pages URL. A web change reaches phones only in a new build.

Open the project:

```bash
npm run cap:open
```

Or open `ios/App/App.xcodeproj` yourself. The first open resolves the local Swift packages under `node_modules`. If Xcode says a package is missing, run `npm install` from the repo root and reopen.

## 4. Signing

1. Select the **App** target.
2. Open **Signing & Capabilities**.
3. Check **Automatically manage signing**.
4. Choose your Team.

Xcode creates the provisioning profile on your Mac. Do not commit it. `.gitignore` already excludes `*.mobileprovision`, `*.p12`, `*.cer`, `*.certSigningRequest`, and `xcuserdata`.

If signing fails because the bundle id is already taken, pick a new id and update both places in section 2.

## 5. Run it

**Simulator.** Choose an iPhone simulator (a 6.7-inch model such as iPhone 16 Pro Max or whatever is current in your Xcode), then Product → Run. The launch screen is the teal Where2P card. Then:

- Allow location when iOS asks. The prompt is the system dialog, from Core Location, not the browser one. The usage string is in `Info.plist`.
- Deny it once, too. Search still works. Try `Austin, TX`.
- The map should pan and zoom, and tiles should load. Search chips should fill the list.
- Tap the Refuge Restrooms or OpenStreetMap link in the footer. It should open in the in-app browser (Safari View), not replace the app.
- Turn the simulator network off (Settings, or Features → Toggle Network Link Conditioner / the network condition in the simulator menu). A red offline bar should show, and Search should say you are offline instead of spinning.

**Phone.** Plug it in, trust the computer, and select the phone as the run destination. On iOS 16 and later the phone needs Developer Mode (Settings → Privacy & Security → Developer Mode). The same checks as the simulator apply. Location on a real device is the one that matters for the permission text.

The status bar uses white icons over the teal header, and the header padding uses `env(safe-area-inset-top)` so the logo sits below the notch and the Dynamic Island. The footer uses the bottom inset so it clears the home indicator. `ios.contentInset` is `never` on purpose. If you change it to `automatic`, the page will be padded twice.

## 6. Archive and upload

1. Set the run destination to **Any iOS Device (arm64)**.
2. Confirm the scheme is **App** and the configuration for Archive is Release (Product → Scheme → Edit Scheme → Archive).
3. Product → Archive.
4. Organizer → **Distribute App** → **App Store Connect** → Upload.

`ITSAppUsesNonExemptEncryption` is `false` because the app only uses the system HTTPS stack. If App Store Connect still asks about encryption, say it only uses standard HTTPS and qualifies for the exemption.

Each upload needs a new build number. Version 1.2 is build 6 (`MARKETING_VERSION` 1.2, `CURRENT_PROJECT_VERSION` 6) on both Debug and Release. 1.1 (5) is already in App Review. Leave that submission alone. 1.2 (6) is the next upload, after that review finishes.

## 7. App Store Connect listing

Create the app at [appstoreconnect.apple.com](https://appstoreconnect.apple.com) with the same bundle id. Suggested answers:

| Field | Value |
| --- | --- |
| Name | Where2P |
| Subtitle | Find public restrooms nearby |
| Primary category | Navigation |
| Secondary category | Travel |
| Content rights | You own or have licensed the rights (the wordmark is the one already in this repo) |
| Age rating | 4+, with the questionnaire below |
| Price | Free |
| Availability | The countries you want |
| Copyright | Use the line you and the other authors want. The README lists Jake Dudum, Darryl Tolentino, Hallie Calhoun, and Adrienne Liu. |
| Support URL | `https://halliecalhoun.github.io/where2p-app/` |
| Marketing URL | `https://halliecalhoun.github.io/where2p-app/` |
| Privacy Policy URL | `https://halliecalhoun.github.io/where2p-app/privacy.html` |
| SKU | `where2p` |

Merge this branch and wait until GitHub Pages is serving `privacy.html` before you submit. Connect checks that the privacy URL loads.

Promotional text (170 characters, you can change it without a new binary):

```
Find a public restroom nearby. Search a city or use your location, see places on a map, and read or leave a review.
```

Description:

```
Where2P helps you find a public restroom while you are out.

Search for a city or address, or use your current location. Nearby listings show up in a list and on a map, with distance and details such as accessible, all-gender, and changing table when the listing includes them. Filters narrow the list and the map. Open now uses OpenStreetMap hours when a listing matches, and says when hours are unknown.

Read reviews from other people, or leave your own. No account is required. You can report a review or block a reviewer. Objectionable reviews are removed.

Listings come from Refuge Restrooms. The map is OpenStreetMap. Names and notes are community-submitted, so they vary.

You can search without sharing your location. If you do share it, Where2P uses it only to look up restrooms near you, and only while the app is open.
```

Keywords (100 characters, comma-separated, no space after the commas):

```
restroom,bathroom,toilet,public,accessible,unisex,map,nearby,changing table,all-gender
```

### Screenshots

This project targets iPhone, so Connect asks for the 6.7-inch and 6.5-inch sizes:

| Display | Portrait pixels | File |
| --- | --- | --- |
| 6.7-inch | 1290 × 2796 | `docs/app-store-screenshots/iphone-6.7-search.png` |
| 6.5-inch | 1284 × 2778 | `docs/app-store-screenshots/iphone-6.5-search.png` |

Those two files are captures of this site running at those exact pixel sizes. They do not include the iOS status bar, because they were not taken in the simulator. You can upload them to get the record started, and replace them with simulator screenshots (File → New Screen Shot, or Device → Trigger Screenshot in the Simulator) once you have run the app. Simulator shots are the better ones to ship.

App previews are optional. Skip them.

### Age rating questionnaire

Answer **None** for violence, sexual content, profanity, substances, horror, gambling, contests, and unrestricted web access. External links open Refuge Restrooms, OpenStreetMap, and the occasional directions URL. That is not a general browser.

Answer **Yes** to user-generated content. Reviews are public text with a display name. There is no account. The app meets [guideline 1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) as follows:

- **Report.** Every review has a Report control. Tapping it asks for confirmation and an optional reason (200 characters or fewer). Confirming hides that review on the device (local storage) and writes a create-only record at `reports/<id>` in Firebase with `restroomId`, `reviewId`, `createdAt`, and the optional `reason`. A door code has the same Report control. That report uses `reviewId` `door-code`. Clients cannot read, edit, or delete reports.
- **Block.** Block reviewer hides every review with that display name on the device, and every door code saved under that name. The match ignores letter case. Reset hidden reviews and codes, in the footer, clears reported reviews, reported codes, and blocked names on that device.
- **Door codes.** One short code or note per restroom (60 characters, no links), with Still works and Didn't work. A device can vote once per code version. Recent failures with no newer confirmation are marked stale.
- **Helpful.** Each review has a Helpful control. A device can vote once. The app waits two seconds between helpful votes. The count is stored at `helpful/refuge-<id>/<reviewId>` as `{ count }` and does not include a name. The review record itself is unchanged.
- **Contact and removal.** The review form says reviews must be respectful and that objectionable content will be removed. The contact is hallieacalhoun@gmail.com, also on the privacy page. Read reports in the Firebase console (admin access bypasses the client rules) and delete the review there.

Republish `database.rules.json` in the Firebase console for `where2p-e3170` after this change is approved, before you submit the 1.2 iOS build. The rules diff is additive: existing review, report, and door-code reads and writes stay valid, and the root stays unreadable. Until the new `helpful` rules are live, marking a review helpful is rejected. Door-code saves are rejected until the `codes` rules are live. Report still hides the review or code on the device if the report write is rejected. Do not deploy the rules as part of merging this branch.

### Review notes

Paste this into App Review Information. There is no demo account.

```
Where2P finds public restrooms. No account.

Location: iOS asks on launch so the app can search near you. Denying permission is fine. Search for Austin, TX instead. Location is when-in-use only (Core Location through Capacitor Geolocation). It is sent to the Refuge Restrooms API as the search point and is not stored by us. A typed city or address is geocoded with OpenStreetMap Nominatim. If that does not answer, Photon (photon.komoot.io) is the fallback.

The map is Leaflet 1.9.4 with OpenStreetMap tiles (tile.openstreetmap.org). Where2P does not use Google Maps. Listings come from the Refuge Restrooms API. Get directions opens walking directions in Apple Maps. On the website it opens OpenStreetMap directions. If a listing includes its own directions URL, that link still opens as written (Safari View on iOS).

Filters: Accessible, Gender-neutral, Changing table, and Open now. They apply to the list and the map. Open now hides places known to be closed and keeps places with unknown hours, labeled Hours unknown. Hide unknown hours is available while Open now is on. Hours come from one OpenStreetMap Overpass query per search, matched by name and distance. Details show the schedule or Hours unknown.

Analytics (iOS only): Firebase Analytics on project where2p-e3170. No IDFA and no App Tracking Transparency prompt. Events: search (typed address or current location), restroom_view, get_directions, filter_toggle (filter name), code_view, code_submit, code_vote, review_upvote, plus the SDK's screen and session events. The website does not send analytics. Door-code text is not sent. GoogleService-Info.plist has to be in the app before this build; see the analytics section below.

Reviews are user-generated (name, rating, and text in Firebase Realtime Database, project where2p-e3170). Every review has Helpful, Report, and Block reviewer. Helpful stores a public count only, with one vote per device. A door code or short note can be saved on a restroom, with Still works and Didn't work. Report on a code hides it on the device and sends a create-only report with review id door-code. Block name hides that display name's reviews and door codes on the device, ignoring letter case. Reset hidden reviews and codes is in the footer. The forms say content must be respectful and that objectionable content will be removed. Contact: hallieacalhoun@gmail.com.

Footer links open in Safari View. Airplane mode shows an offline message. Search, the map, and reviews need a connection.
```

Add a phone number Connect can use. That field is required and it is yours, not something this repo can fill in.

## 8. Privacy nutrition label

Answer from what the app actually does. **Data Used to Track You: none.** **Data Linked to You: none.** There is no account and no IDFA. The iOS app uses Firebase Analytics without the advertising identifier and without an App Tracking Transparency prompt. The name on a review is not tied to an Apple ID or a device id by this app.

Under **Data Not Linked to You**, declare:

| Data type | Purpose | Why |
| --- | --- | --- |
| Precise Location | App Functionality | "Use my location" and the launch lookup. Coordinates go to the Refuge Restrooms API. Not stored by Where2P. |
| Coarse Location | App Functionality | The person can choose Approximate Location on the iOS prompt. Same use as precise. |
| Search History | App Functionality | The city or address is sent to OpenStreetMap Nominatim to geocode, or to Photon (photon.komoot.io) if Nominatim does not answer. The last query and the coordinates it found also sit in session storage on the device. |
| Name | App Functionality | The name someone types on a review. Stored in Firebase Realtime Database (`where2p-e3170`, us-central1) and shown with the review. |
| Other User Content | App Functionality | The rating and review text, same Firebase path. A helpful vote stores only a count at `helpful/refuge-…`. A report may include an optional reason (200 characters or fewer) under `reports/`. Clients cannot read reports. |
| Product Interaction | Analytics | iOS only. Firebase Analytics on `where2p-e3170`: search method, restroom view, directions, filter toggles, door-code view, submit, and vote, and review helpful votes, plus screen and session events. Not linked to a person. The website does not send these. |
| Device ID | Analytics | iOS only. Firebase's app instance id. Not the advertising identifier, not used to track across other companies' apps, and not linked to a review name. |

Do not declare email, phone, photos, health, financial info, contacts, browsing history, purchases, or advertising data. Do not turn on tracking. Do not answer that the app collects the advertising identifier.

The app does not collect the advertising identifier. On iOS, Firebase Analytics creates an app instance id, which is the Device ID row above. Loading Leaflet, Firebase, the font, and map tiles does send an IP address to cdnjs, Google, and the OpenStreetMap tile servers as part of fetching those files. That is disclosed on `privacy.html`. It is not a data type you collect into your own database.

`ios/App/App/PrivacyInfo.xcprivacy` records the same types for the privacy manifest, with tracking off. Capacitor's own manifest is pulled in by the Swift package.

## 9. Guideline 4.2

Apple rejects apps that are just a website in a web view. This project is still HTML inside WKWebView, so that risk is not gone. What is native:

- Core Location through `@capacitor/geolocation`, with `NSLocationWhenInUseUsageDescription`. The plugin also asks for `NSLocationAlwaysAndWhenInUseUsageDescription` because of the library it uses. The app never requests Always, and `Info.plist` has no location background mode. The prompt the person sees is while-in-use.
- A launch screen and a 1024 icon built from the teal header and the Where 2P wordmark (`assets/icon-only.png`, `assets/splash.png`). Regenerate with `npx @capacitor/assets generate --ios` after you change those sources.
- Status bar overlay with white icons, and safe-area padding so the UI misses the notch and the home indicator.
- `@capacitor/network` plus an offline bar. Search, location lookup, the directory, and reviews fail with a clear message when there is no connection.
- `http` and `https` links to other sites open in the in-app browser instead of navigating the web view away from the app.
- Firebase Analytics through `@capacitor-firebase/analytics`, without the advertising identifier. See section 10. The website build does not use it.
- The web view is pinned to a mobile layout so the map and the search field behave like the phone site. Map tiles, Nominatim, Photon, Refuge Restrooms, and Firebase are loaded as subresources. `limitsNavigationsToAppBoundDomains` is left off so those hosts are not blocked.

If review rejects 4.2 anyway, more CSS will not fix it. The next step is a native screen (a SwiftUI list, for example) rather than another wrapper pass.

## 10. Analytics for 1.2

The iOS app uses `@capacitor-firebase/analytics` 8 against Firebase project `where2p-e3170`. The website and GitHub Pages do not log events. There is no IDFA collection: `capacitor.config.js` enables the Swift package trait `AnalyticsWithoutAdIdSupport`, which links `FirebaseAnalyticsCore` instead of the ad-id build. `Info.plist` does not contain `NSUserTrackingUsageDescription`, and ad personalization is off. Do not add an App Tracking Transparency prompt.

`GoogleService-Info.plist` is not in git. The Xcode project already has it as a resource at `ios/App/App/GoogleService-Info.plist`, so the build fails until the file is there. Dropping the file in that path is the whole install. Do not commit it.

1. Open [Firebase console](https://console.firebase.google.com/) and select project **where2p-e3170**. Do not download a plist from any other project.
2. Project settings → Your apps. Select the iOS app whose bundle id is `com.where2p.where2p`. If it is not listed, add an iOS app with that bundle id, enable Google Analytics, and do not enable ads.
3. Download **GoogleService-Info.plist**.
4. Save it as `ios/App/App/GoogleService-Info.plist`. `npm run ios:configure` checks that the file's project is `where2p-e3170` and its bundle id is `com.where2p.where2p`, and stops if it is not.
5. From the repo root:

```bash
npm install
npm run cap:sync
```

`cap:sync` copies the site into the app, refreshes the Swift packages (including Firebase Analytics with the no-IDFA trait), and re-applies the Info.plist keys. This project uses Swift Package Manager. There is no Podfile and no `pod install`.

6. Open `ios/App/App.xcodeproj`. The plist should already be in the App target's Copy Bundle Resources. Archive as 1.2 (6) only after 1.1 (5) finishes App Review.

Until the plist is in the bundle, the plugin logs that Firebase is not configured and analytics calls do nothing. The rest of the app still runs. A plist from a different Firebase project is rejected by `npm run ios:configure`.

Events, all from the iOS app:

| Event | When | Parameters |
| --- | --- | --- |
| `search` | A search starts | `method`: `address` or `current_location`. The typed text is not sent. |
| `restroom_view` | Details open | `restroom_id` |
| `get_directions` | Directions | `restroom_id` |
| `filter_toggle` | A filter chip | `filter_name`, `enabled` (`true` or `false`) |
| `code_view` | A door code is shown | `restroom_id`. The code text is not sent. |
| `code_submit` | A door code is saved | `restroom_id`. The code text is not sent. |
| `code_vote` | Still works or Didn't work | `restroom_id`, `vote` (`works` or `didnt_work`). The code text is not sent. |
| `review_upvote` | Helpful on a review | `restroom_id`. The review text is not sent. |
| `screen_view` | Home, details, reviews, add review | screen name, via `setCurrentScreen` |
| `session_start` and `first_open` | Automatic, from the native SDK once the plist is present | none we set |

## 11. After the site changes

```bash
npm run cap:sync
```

Then archive again with a higher build number.

The Pages site does not use this command. Pushing `master` is still how the website updates.

## Known limits

- Public OpenStreetMap tiles are what the site already uses. The tile servers are not meant for a large production app. Fine for a first build. If traffic grows, point Leaflet at a tile host that allows it.
- Opening hours depend on a public Overpass server and on someone having tagged `opening_hours` near that listing. One query is sent per search. If the servers are busy, listings say Hours unknown. Open now still shows those.
- Review, report, and door-code access is `database.rules.json` on the `where2p-e3170` Realtime Database (us-central1). Publishing those rules is a Firebase console or CLI step, not an Xcode one. See the README. After this file changes on `master`, republish it in the Firebase console (Realtime Database → Rules → Publish) or with `npx firebase-tools deploy --only database` before you submit the build. Report writes and door-code saves fail until that publish. Hiding a review or code on the device does not.
- `NSLocationAlwaysAndWhenInUseUsageDescription` is present because `@capacitor/geolocation` 8 says the underlying iOS library requires the key. Do not add the location background mode.
