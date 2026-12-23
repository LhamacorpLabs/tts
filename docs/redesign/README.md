# Redesign mockup

A clickable prototype of every page, made as a Claude design canvas: <https://claude.ai/artifact/6f2zJXsjrqH2uQnskt2VoL> (private to its author; the files here are the source).

- `Main.dc.html`: the whole prototype in one file (Studio, Voices with Library and Presets tabs, the earlier clone wizard, share dialogs, Account, GPU workers, Analytics, sign-in, verify email, public share link with PIN and expired states, 404). It needs the design canvas runtime to render, so it does not open as a plain page. The bar at the bottom of the prototype jumps to the signed-out screens; the theme (dark or light) is a tweak.
- `canvas.json`: the canvas index it was published with.

## What the app already has

Implemented in the frontend: Voices tabs with Library merged in, the one-screen clone dialog, the user menu and Admin nav group, the Account save bar, the GPU summary strip, the storage meter in the sidebar, and the shared page rhythm.

## Also implemented

Single voice button with a searchable list in Studio, the Original / With effects switch in the effects panel, the split sign-in page. The share dialogs, Analytics and the public share page already had what the mockup shows (expiry, PIN, effects option, KPI strip, daily chart, heatmap), so they only got the shared styling.

## Light theme

Set from the account menu and remembered per browser (`tts.theme`). The stylesheet takes all its colours from variables set on `<html data-theme>`.

## Verify email

Verify email is a centred card that re-checks every five seconds.

## Effects panel (second pass)

`Effects.dc.html` is the compact panel that replaced the first effects design: a player with an Original / With effects switch, a preview that renders by itself half a second after the last change, a grid of styles, one line per slider and a single footer. The app follows it.

The numbers and names in the prototypes are sample data.
