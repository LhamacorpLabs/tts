# Redesign mockup

A clickable prototype of every page, made as a Claude design canvas: <https://claude.ai/artifact/6f2zJXsjrqH2uQnskt2VoL> (private to its author; the files here are the source).

- `Main.dc.html`: the whole prototype in one file (Studio, Voices with Library and Presets tabs, clone wizard, share dialogs, Account, GPU workers, Analytics, sign-in, verify email, public share link with PIN and expired states, 404). It needs the design canvas runtime to render, so it does not open as a plain page. The bar at the bottom of the prototype jumps to the signed-out screens; the theme (dark or light) is a tweak.
- `canvas.json`: the canvas index it was published with.

## What the app already has

Implemented in the frontend: Voices tabs with Library merged in, the three-step clone dialog, the user menu and Admin nav group, the Account save bar, the GPU summary strip, the storage meter in the sidebar, and the shared page rhythm.

## Not implemented yet

- Studio: single voice dropdown (the app keeps the chip bar), slots counter inside the composer, grouped effects panel with presets and an Original / With effects switch, row layout with fewer icons.
- Share dialogs: clip share with expiry, PIN and "include effects" in one dialog; three visibility options for voices.
- Analytics: KPI strip, daily chart, heatmap restyle.
- Sign-in split layout, verify-email, public share and 404 restyle.
- Light theme.

All numbers and names in the prototype are sample data.
