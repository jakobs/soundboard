# Improv Soundboard

A phone web app for improv theater: record short snippets (a word, a sentence), play a song, and fire the snippets over the song by tapping pads.

**Open it:** https://jakobs.github.io/soundboard/. On the phone, use *Add to Home Screen* to get a full-screen app that also works offline.

## Use
- **● Rec**: tap to start recording, tap again to stop. Then name the pad and pick its color and volume. Silence at the start and end is trimmed, and the level is normalized, so pads fire instantly.
- **Pads**: they fire the moment you touch them. Tapping a pad again restarts it. **■ Stop all** stops everything, including the song.
- **Song**: *+ Song* loads audio files from the phone. **Duck** lowers the song while a snippet plays (the slider sets how far).
- **✎ Edit**: tap pads to rename, recolor, reorder or delete them.
- **☀ Awake**: keeps the screen on during the show.

Everything is stored locally in the browser (IndexedDB) and nothing is uploaded. Recordings live on the device and browser you made them with.

## Tips
- iPhone: if pads are quiet or silent, check the volume and the ring/silent switch. The app asks iOS for "playback" mode, which normally ignores the switch.
- Record in a quiet spot. While recording, the mic also picks up any song that is playing.
