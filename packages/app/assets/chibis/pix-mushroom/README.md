# Mushroom pixel sheets

The five sprite sheets of the "Mushroom (pixel)" avatar, one of the four pixel art packs of the
Slime's avatars (with the Goblin (pixel), the Flying eye (pixel) and the Skeleton (pixel), all
drawn in the same pixel style).

- Source: the "Monsters Creatures Fantasy" pack by LuizMelo on itch.io:
  https://luizmelo.itch.io/monsters-creatures-fantasy
- Author: LuizMelo (luizmelo.itch.io).
- Licence: CC0 1.0 Universal (Public Domain Dedication), see `LICENSE.txt`. The pack's page says
  that no generative AI was used, and that credits are not required but greatly appreciated:
  "Monsters Creatures Fantasy" by LuizMelo (luizmelo.itch.io).
- The five PNG files are the sheets of the pack as published, renamed only. The app reads each
  sheet as a grid, one row of frames, cells of 150 x 150 pixels, the foot of the character at
  (76, 101) in its cell. The art is drawn to the pixel: the app draws these sheets without
  smoothing, at scales where a pixel of the sheet covers a whole number of screen pixels, so that
  its pixels stay square.

| File                   | Frames | fps | Scale | Role                                  |
| ---------------------- | ------ | --- | ----- | ------------------------------------- |
| `mushroom-idle.png`    | 4      | 6   | 1.5   | idle (rest, looping)                  |
| `mushroom-run.png`     | 8      | 12  | 1.5   | move                                  |
| `mushroom-attack.png`  | 8      | 12  | 1.5   | act                                   |
| `mushroom-takehit.png` | 4      | 12  | 1     | pain (it is knocked down to the left) |
| `mushroom-death.png`   | 4      | 8   | 1.5   | end                                   |
