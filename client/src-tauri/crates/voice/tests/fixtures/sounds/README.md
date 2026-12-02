# Custom-sound fixtures

Tiny generated clips used by the custom-sound import tests (`custom_sound.rs`).
They contain synthesised sine tones only: no speech, no music, no recording of
a person. The files and the commands that produced them are dedicated to the
public domain under CC0-1.0, like the embedded notification bank.

Generated 2026-11-30 with FFmpeg 8.1.1 (libmp3lame, libvorbis, libopus):

| File | What it is | How it was made |
|---|---|---|
| `valid.mp3` | 0.35 s 440 Hz mono at 44.1 kHz, 32 kbit/s, with a Xing/Info frame and no ID3 tag | `ffmpeg -f lavfi -i sine=frequency=440:sample_rate=44100:duration=0.35 -ac 1 -c:a libmp3lame -b:a 32k valid.mp3` |
| `valid_id3.mp3` | the same signal with a Xing frame and an ID3v2.3 tag | `ffmpeg -f lavfi -i sine=frequency=440:sample_rate=44100:duration=0.35 -ac 1 -c:a libmp3lame -b:a 32k -id3v2_version 3 -metadata title=RosTalk valid_id3.mp3` |
| `valid.ogg` | 0.35 s 440 Hz mono at 44.1 kHz, Vorbis quality 0 | `ffmpeg -f lavfi -i sine=frequency=440:sample_rate=44100:duration=0.35 -ac 1 -c:a libvorbis -q:a 0 valid.ogg` |
| `truncated.mp3` | `valid.mp3` cut at 60% of its length, so the Xing frame promises more audio than the file holds | first 0.6 of the bytes of `valid.mp3` |
| `too_long.mp3` | 6 s 440 Hz mono at 22.05 kHz, 8 kbit/s (MPEG-2), longer than the 5 s limit | `ffmpeg -f lavfi -i sine=frequency=440:sample_rate=22050:duration=6 -ac 1 -c:a libmp3lame -b:a 8k -write_xing 0 -id3v2_version 0 too_long.mp3` |
| `opus.ogg` | 0.3 s 440 Hz mono at 48 kHz, Opus in Ogg (must be rejected) | `ffmpeg -f lavfi -i sine=frequency=440:sample_rate=48000:duration=0.3 -ac 1 -c:a libopus -b:a 24k opus.ogg` |

Every file is well under the 2 MiB import limit; the valid clips are under
5 KB. To regenerate them, run the commands above from this directory with any
recent FFmpeg build.

`mention-p36-a.wav` is not an import fixture: it is the mention cue as shipped
in stage P36, kept as the reference that the P40 "uh-oh" motif is compared
against in `sounds.rs` (`the_mention_motif_no_longer_matches_the_p36_candidate`).
It is a byte copy of that bank file and is CC0-1.0 like the rest of the built-in
bank.
