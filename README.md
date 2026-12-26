# Band Export

A static page that reads the history stored on a Hume Band V2 over Bluetooth, keeps two people's records apart, and sends them to ChatGPT. No server, no account, no build step.

- **Use on iPhone:** open the page in the free Bluefy app. Safari has no Bluetooth.
- **Use on a Mac:** `python3 -m http.server 8765 --bind 127.0.0.1`, then open http://127.0.0.1:8765 in Chrome.
- **If the band is not in the list:** close the Hume app on the phone that uses it. A band accepts one connection at a time.
- **Analyze:** opens the share sheet with the full data file and the prompt; choose ChatGPT. iOS gives web pages no other way to pass a file.
- **Quick analysis:** a link that opens ChatGPT directly with the prompt and a summary of the latest 14 days typed in, but no file. The health summary is part of that link.
- **After changing `app.js` or `band.js`:** raise the `?v=` numbers in `index.html` and `app.js`, or phones keep the old copy.
- **Test:** `node --test`

`band.js` is the protocol and export, `app.js` is Bluetooth, storage and buttons. `request()` in `band.js` only allows read commands; never add mode `0x99` (it deletes history).

Records live in the browser's storage, so save a backup now and then. Exports and backups are not encrypted and must never be committed.

Tested on firmware 0.0.5.9. Protocol ported from [j2208-band-tools](https://github.com/brendangooden/j2208-band-tools), MIT, Copyright (c) 2026 Brendan Gooden.
Not affiliated with Hume. Not a medical device.
