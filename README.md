# Improv Soundboard

A phone web app for improv theater: record short snippets (a word, a sentence), play a song, and fire the snippets over the song by tapping pads.

**Open it:** https://jakobs.github.io/soundboard/. On the phone, use *Add to Home Screen* to get a full-screen app that also works offline.

## Use
- **● Rec**: tap to start recording, tap again to stop. A new numbered pad appears with its color picked automatically. Silence at the start and end is cut off and the level is evened out.
- **Pads**: they fire the moment you touch them, and a small ring shows how far along they are. Tapping a pad again restarts it. **■ Stop all** stops everything, including the song.
- **Song**: *+ Song* loads audio files from the phone.
- **✎ Edit**: tap a pad to clip it (drag the start and end handles on the waveform), change its volume, move it or delete it. Edit mode also shows *Music volume* and *Music while a snippet plays* (how loud the song stays while a pad is sounding).
- **☀ Awake**: keeps the screen on during the show.

Everything is stored locally in the browser (IndexedDB) and nothing is uploaded. Recordings live on the device and browser you made them with.

## Tips
- iPhone: if pads are quiet or silent, check the volume and the ring/silent switch. The app asks iOS for "playback" mode, which normally ignores the switch.
- Record in a quiet spot. While recording, the mic also picks up any song that is playing.
