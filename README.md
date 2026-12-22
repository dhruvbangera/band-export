# Band Export

A static page that reads the history stored on a Hume Band V2 over Bluetooth, keeps Dad's and Mom's records apart, and exports one JSON file for ChatGPT. No server, no account, no build step.

- **Use on iPhone:** open the page in the free Bluefy app. Safari has no Bluetooth.
- **Use on a Mac:** `python3 -m http.server 8765 --bind 127.0.0.1`, then open http://127.0.0.1:8765 in Chrome.
- **Before syncing:** close the Hume app on the phone that uses that band. A band accepts one connection at a time.
- **Analyze:** opens the share sheet with the data file and the prompt; choose ChatGPT. Where sharing files is not supported, it saves the file and opens ChatGPT with the prompt filled in.
- **Test:** `node --test`

`band.js` is the protocol and export, `app.js` is Bluetooth, storage and buttons. `request()` in `band.js` only allows read commands; never add mode `0x99` (it deletes history).

Records live in the browser's storage, so save a backup now and then. Exports and backups are not encrypted and must never be committed.

Tested on firmware 0.0.5.9. Protocol ported from [j2208-band-tools](https://github.com/brendangooden/j2208-band-tools), MIT, Copyright (c) 2026 Brendan Gooden.
Not affiliated with Hume. Not a medical device.
