// Public Firebase web config for the where2p-e3170 review database
// (Realtime Database in us-central1). These values identify the client app.
// They are not server secrets. Who can read or write reviews is decided by
// the project's Realtime Database rules, not by hiding this file.
window.WHERE2P_CONFIG = {
  firebase: {
    apiKey: "AIzaSyCCeiGkGvto69IzgB_BVIby2vlU_fBV15M",
    authDomain: "where2p-e3170.firebaseapp.com",
    databaseURL: "https://where2p-e3170-default-rtdb.firebaseio.com",
    projectId: "where2p-e3170",
    storageBucket: "where2p-e3170.firebasestorage.app",
    messagingSenderId: "203792152294",
    appId: "1:203792152294:web:56e130f89eb94bf43eed27",
    measurementId: "G-XK50KSCZDJ"
  },
  // Places API (New) key. Empty here on purpose. A real key belongs in
  // gitignored js/config.local.js, copied from js/config.local.example.js.
  // With no key, hours stay on OpenStreetMap.
  places: {
    apiKey: ""
  }
};
