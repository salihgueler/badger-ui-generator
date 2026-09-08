# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React, Vite, and strict TypeScript. The product runs only through the local Vite development server and has no backend, account, hosted service, native helper, or separately installed CLI.

## Users

The primary users are technical owners of the original non-wireless Pimoroni Badger 2040. They create a static badge screen on their laptop, inspect its exact pixels, and install it over Web Serial. The first release must also support a controlled conference demonstration using current Chrome on macOS.

## Product Purpose

Badger UI Generator creates, validates, exports, backs up, installs, verifies, and restores static monochrome Badger 2040 screens entirely on the user's laptop. Success means the exact 296×128 one-bit frame shown in the browser is the frame exported as PNG and rendered after the badge is disconnected and rebooted, without exposing user or device data to a network.

## Positioning

The product uses one canonical browser-generated pixel frame for preview, validation, export, and deployment. The badge performs no layout, font rendering, image conversion, QR generation, or cropping; it only renders the verified one-bit bitmap through a small fixed startup program.

## Operating Context

Users work at desktop widths of at least 1024 CSS pixels in a recent Chrome or Edge browser on macOS, Windows, or Linux. They may design and export while disconnected. Device work starts only after an explicit Web Serial action and targets one badge at a time through a compatible official Pimoroni MicroPython raw REPL. Firmware installation remains a documented prerequisite outside the application.

The supported device workflow is inspect, positively identify, back up affected files, download an optional backup archive, stage and verify replacement files, finalize transactionally, restart, and obtain physical visual confirmation. Restoration is restricted to the device that produced the local backup.

## Capabilities and Constraints

- Every design is exactly 296×128 pixels, one bit per pixel, black and white, static, and single-screen.
- Paint mode supports pencil, eraser, 1/3/5-pixel brushes, continuous pointer strokes, undo, redo, and guarded clear.
- Image Template uses fixed 128×128 media and 168×128 text regions, required name, optional title and company, one bundled font, deterministic text fitting, crop/zoom/reposition, dither, and threshold conversion.
- QR Template uses the same fixed layout, local-only HTTP(S) URL encoding, medium error correction, a four-module quiet zone, integer scaling, and at least two output pixels per module.
- PNG download is available for every valid design and contains the exact canonical frame.
- Independent drafts and active mode persist locally. Named projects and editable project-file interchange are excluded.
- Web Serial is the only device transport. WebUSB, mass-storage manipulation, UF2 flashing, and native helpers are excluded.
- Deployment must reject Badger 2040 W, other boards, unknown hardware, incompatible firmware, inadequate storage, and any device whose identity cannot be proven.
- The first deployment must create and verify a browser-stored, device-keyed backup before modifying startup behavior.
- Deployment and restoration stage temporary files, verify bytes before finalization, preserve the previous startup state until the switch, and never activate partial content.
- Installed and visually confirmed are separate states. Complete success requires the user's physical confirmation.
- Diagnostics exclude uploaded content, entered text and URLs, bitmaps, and backup file contents.
- No user content, device data, diagnostics, analytics, or backup content may leave the laptop.
- Narrow layouts, Safari, mobile browsers, Badger 2040 W, interactive badge apps, multiple screens, animation, grayscale, color, touch drawing, keyboard drawing, flexible layouts, custom fonts, and hosted deployment are excluded from v0.

## Brand Commitments

The product name is **Badger UI Generator**. It is a technical maker tool rather than a badge-styled novelty interface. Its confirmed visual constraints are a minimalist, clean, black-and-white workspace; a dominant exact-pixel preview; restrained semantic status color; and a non-color indicator for every color-coded state.

## Evidence on Hand

The v0 specification supplies the complete product and acceptance requirements. No physical Badger 2040, official firmware fixture, cross-platform browser matrix, or hardware-backed deployment evidence is currently present in the project. Future work must not claim hardware acceptance without completing the required device, reboot, interruption, and restoration demonstrations.

## Product Principles

1. One canonical frame is the source of truth everywhere.
2. Designing offline is a complete, first-class workflow; device absence is not an error.
3. Device writes are explicit, inspectable, backed up, transactional, and recoverable.
4. Unsupported or unproven environments fail closed with actionable explanations.
5. Completion means verified bytes plus human confirmation of the physical display.

## Accessibility & Inclusion

All controls outside paint drawing are keyboard operable and semantically labelled, with visible focus, sufficient contrast, live status announcements, and text or icon equivalents for status color. Mouse and trackpad are the only supported paint inputs in v0; touch and keyboard drawing are explicit non-goals.
