<div align="center">
 
<img src="soundcloud.png" alt="SoundCloud" width="96" height="96" />
 
# SoundCloud for Audion
 
Search and stream SoundCloud directly inside [Audion](https://audionplayer.com).
 
![Version](https://img.shields.io/badge/version-1.0.0-ff5500)
![License](https://img.shields.io/badge/license-MIT-blue)
![Type](https://img.shields.io/badge/type-JS%20plugin-yellow)
![Category](https://img.shields.io/badge/category-streaming-orange)
 
</div>
 
---
 
## Overview
 
**SoundCloud** is a streaming and metadata provider plugin for Audion. It lets you search SoundCloud for tracks, albums, and artists, then play the full audio through Audion's player, with support for both progressive and HLS streams.
 
## Features
 
- **Search**: find tracks, albums, and artists on SoundCloud
- **Full-length streaming**: plays progressive and HLS audio, not just previews
- **Metadata provider**: title, artist, and artwork are supplied to Audion's library and player UI
- **Native playback**: resolved stream URLs are handed to Audion's own player, so playback controls behave like local files
- **Lightweight**: a single `index.js` entry point, no build step
 
## Installation
 
1. Download or clone this repository:
 
```bash
git clone https://github.com/dupitydumb/soundcloud-stream.git
```
 
2. Copy the folder into Audion's plugins directory (or install it from Audion's plugin manager, if available in your version).
3. Restart Audion, then enable **SoundCloud** under **Settings → Plugins**.
 
> Plugin location and menu names may differ between Audion versions. Check the Audion docs for your build.
 
## Usage
 
1. Open Audion and use the search bar.
2. Choose **SoundCloud** as the source.
3. Search for a track, album, or artist.
4. Click a result to start streaming.
 
## Plugin manifest
 
| Field | Value |
| --- | --- |
| Name | SoundCloud |
| Safe name | `soundcloud` |
| Version | 1.0.0 |
| Type | `js` |
| Entry | `index.js` |
| Category | `streaming` |
| Provides | `stream`, `metadata` |
| License | MIT |
 
### Permissions
 
| Permission | Why it's needed |
| --- | --- |
| `network:fetch` | Query SoundCloud for search results, metadata, and stream URLs |
| `storage:local` | Store plugin data locally on your device |
| `player:control` | Hand resolved streams to Audion's player |
 
The plugin does not request any other permissions.
 
## Project structure
 
```
soundcloud-stream/
├── index.js        # Plugin logic (search, metadata, stream resolution)
├── plugin.json     # Audion plugin manifest
└── soundcloud.png  # Plugin icon
```
 
## Limitations
 
- Only publicly available tracks can be streamed.
- Availability and audio quality depend on what SoundCloud exposes for each track.
- SoundCloud may change its internal endpoints at any time, which can temporarily break search or playback until the plugin is updated.
 
## Troubleshooting
 
**Search returns nothing**
Check your internet connection, then restart Audion. If it persists, SoundCloud may have changed its API; please open an issue.
 
**A track won't play**
The track may be private, region-locked, or removed. Try another track to confirm the plugin itself is working.
 
**Plugin doesn't show up**
Make sure `plugin.json` sits at the root of the plugin folder and that you restarted Audion after copying it.
 
## Contributing
 
Issues and pull requests are welcome.
 
1. Fork the repository
2. Create a branch: `git checkout -b feature/my-change`
3. Commit your changes and push
4. Open a pull request
 
## Disclaimer
 
This is an unofficial community plugin and is not affiliated with or endorsed by SoundCloud. All music and metadata belong to their respective artists and rights holders. Please use this plugin in accordance with SoundCloud's Terms of Use and support the artists you enjoy.
 
## License
 
Released under the [MIT License](LICENSE).
 
---
 
<div align="center">
 
Made by the Audion Community
 
</div>
 
