# Privacy

Lakes 3D is built to work without knowing who you are.

## The app

- **No account, no sign-in, no tracking, no adverts, no analytics.**
- **Your routes stay on your device.** They are saved in the browser's own storage on your phone or computer and are never uploaded.
- **The offline map is a download, nothing more.** Fetching it tells the server only what any web request does (see "The server" below).
- **Location.** Only when you press the locate button does the app ask your browser for your position (your browser or phone asks your permission first). It is used on your device to draw your dot on the map and is never sent or stored anywhere. Press the button again to stop it; you can also withdraw the permission in your browser or phone settings at any time.
- **What is kept on your device.** Your saved routes and the route you are part-way through drawing, the offline map if you download it, a few settings (such as photo view and whether route notes are shown), the fact that you have accepted the safety notice, and a short record of when the map was downloaded and opened (shown under Storage check in the menu, to help explain a download that goes missing). This uses the browser's own storage, not cookies, and you can clear it at any time in your browser settings. Nothing in it is sent to us.
- **Route links.** A route link contains the route's name and the points it passes through. Anyone you send the link to can see that route. The app removes the link from the address bar once it has opened it.
- **Links that leave the app.** Three buttons open another service, and only when you press them. "Plan with your AI" opens Claude or ChatGPT with the request you typed; if you typed nothing, it includes the grid reference of the middle of the map on screen, which is close to where you are if the map is following your position. "Check with AI" gives you a route link to pass to your AI assistant, which sends that route's points to the connector. Directions to a car park open Google Maps with that car park as the destination. Each of those services handles what it receives under its own privacy policy.

## The AI connector

The connector lets an AI assistant plan routes. When an assistant uses it:

- **It receives** the place names, route points and options the assistant sends (for example "Glenridding to Helvellyn, avoid Striding Edge"). It does not receive your name, your account or the rest of your conversation.
- **It stores nothing.** Each request is answered and forgotten. There is no database of requests or routes.
- **Your AI provider** (Anthropic, OpenAI or another) handles your conversation under its own privacy policy. Lakes 3D has no access to it.

## The server

The app and connector are hosted on Cloudflare. Like any web host, Cloudflare processes each request's IP address, time and the address requested in order to deliver it and to protect the service, and keeps short-lived operational logs. Lakes 3D does not add any logging of its own and does not use these logs to identify anyone. See Cloudflare's privacy policy for how it handles that data.

## Contact

Lakes 3D is a personal project. Questions about privacy can be raised through the project's GitHub page.

Last updated: 30 November 2026.
