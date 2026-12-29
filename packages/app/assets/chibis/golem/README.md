# Golem sheets

The five sprite sheets of the "Golem" avatar, one of the five painted packs of the Slime's avatars
(with the Sprout Slime, the Mushroom, the King Slime and the Mech, all drawn in the same style).

- Source: the "Golem" pack of SpriteCanvas, free sprite sheets:
  https://spritecanvas.com/free-sprite-sheets/
- Author: SpriteCanvas (spritecanvas.com).
- Licence: CC0 1.0 Universal (Public Domain Dedication), see `LICENSE.txt`. Credit is welcome but
  not required: "Sprites by SpriteCanvas (spritecanvas.com)".
- The five PNG files are the sheets of the pack as published, unchanged. The app reads each sheet
  as a grid, eight frames on a row, cells of 288 x 301 pixels, the foot of the character at
  (149, 271) in its cell.

| File               | Frames | fps | Role                                       |
| ------------------ | ------ | --- | ------------------------------------------ |
| `golem-idle.png`   | 21     | 5   | idle (rest, looping)                       |
| `golem-walk.png`   | 20     | 10  | move                                       |
| `golem-attack.png` | 28     | 15  | act                                        |
| `golem-hurt.png`   | 8      | 15  | pain                                       |
| `golem-death.png`  | 24     | 15  | end (drawn smaller: its fall spreads wide) |
