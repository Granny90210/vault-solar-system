# Vault Solar System

See your vault as a vaporwave 3D solar system, inside a retro desktop of its own.

![Vault Solar System](images/screenshot.png)

- **The sun** is your home note: one called `Home` or `INDEX`, or else your most-linked note.
- **Each folder is a planet**, styled after a real one (Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus or Neptune) in neon colours. Your biggest folder is always the gas giant.
- **Each note is a moon.** Crowded folders keep their best-connected notes as moons and turn the rest into an asteroid belt.
- **Links glow** between notes when you visit a planet or select a note, with pulses travelling along them.

## Using it

Open it from the orbit icon in the ribbon, or the command palette: **Vault Solar System: Open**.

- Drag to orbit, scroll to zoom. Click a planet to fly to it, click a moon to open its note in Obsidian.
- **Vault Solar System: Show current note** flies to the note you have open.
- With **Follow along** on (the default), the camera flies to each note you open.
- The toolbar and menus inside the tab hold the rest: search, a timeline of how your vault grew, a path finder between two notes, a ship you can fly (WASD), colour schemes, a synth music player, a screensaver, saving a picture, and **Regenerate** for new planet surfaces from a seed.
- Right-click a planet to hide it from the map. Your notes are never touched; **File → Hidden planets…** brings it back.

## Settings

- **Replace graph view** (off by default): open the solar system wherever Obsidian would open the graph view. The local graph is left alone.
- **Follow along**: fly to each note you open.
- **Hidden folders to include**: folders starting with a dot that you want shown anyway.
- **Picture folder**: where **File → Save picture** puts its images.

## Good to know

- Desktop only. It uses WebGL, so a reasonably recent graphics card helps; **Tools → Performance mode** lightens the load (and switches on by itself on battery).
- No network access: everything runs locally and nothing leaves your computer.
- The plugin only writes to your vault when you ask it to: editing or creating a note, ticking a checkbox, or saving a picture.

## Building from source

```
npm install
npm run build
```

This writes `main.js`. The app itself lives in `app/`, the Obsidian side in `src/`.

## Licence

MIT. Includes [three.js](https://threejs.org) (MIT).
