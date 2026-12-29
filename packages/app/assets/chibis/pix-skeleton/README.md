# Skeleton pixel sheets

The five sprite sheets of the "Skeleton (pixel)" avatar, one of the four pixel art packs of the
Slime's avatars (with the Goblin (pixel), the Mushroom (pixel) and the Flying eye (pixel), all
drawn in the same pixel style).

- Source: the "Monsters Creatures Fantasy" pack by LuizMelo on itch.io:
  https://luizmelo.itch.io/monsters-creatures-fantasy
- Author: LuizMelo (luizmelo.itch.io).
- Licence: CC0 1.0 Universal (Public Domain Dedication), see `LICENSE.txt`. The pack's page says
  that no generative AI was used, and that credits are not required but greatly appreciated:
  "Monsters Creatures Fantasy" by LuizMelo (luizmelo.itch.io).
- The five PNG files are the sheets of the pack as published, renamed only. The app reads each
  sheet as a grid, one row of frames, cells of 150 x 150 pixels, the foot of the character at
  (84, 101) in its cell, two pixels right of the middle so that the whole of it, the sword
  included, sits at the centre. The art is drawn to the pixel: the app draws these sheets without
  smoothing, at scales where a pixel of the sheet covers a whole number of screen pixels, so that
  its pixels stay square.

| File                   | Frames | fps | Scale | Role                                     |
| ---------------------- | ------ | --- | ----- | ---------------------------------------- |
| `skeleton-idle.png`    | 4      | 6   | 1.5   | idle (rest, looping)                     |
| `skeleton-walk.png`    | 4      | 8   | 1.5   | move                                     |
| `skeleton-attack.png`  | 8      | 12  | 1     | act (its slash runs wide)                |
| `skeleton-takehit.png` | 4      | 12  | 1     | pain (it is knocked down and falls wide) |
| `skeleton-death.png`   | 4      | 8   | 1     | end                                      |
