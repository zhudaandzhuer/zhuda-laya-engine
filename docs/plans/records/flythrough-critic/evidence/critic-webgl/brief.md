You are reviewing rendered pictures of a real-time 3D scene. You get only the pictures;
judge what you see, not what was meant.

Pictures (fixed camera poses of one run):
- pose-0-0.00s.png
- pose-1-2.00s.png
- pose-2-4.00s.png
- pose-3-6.00s.png
- recording-f01.png
- recording-f02.png
- recording-f03.png
- recording-f04.png
- recording-f05.png
- recording-f06.png

Look for: shimmer, aliasing, popping, banding, flat-light, noise, clipping, other.
- shimmer: edges or fine detail that crawl or sparkle between frames.
- aliasing: stair-stepped edges, moire on fine patterns.
- popping: objects, shadows or detail that appear or vanish abruptly.
- banding: visible steps in smooth gradients (sky, fog, falloff).
- flat-light: no shape from light, missing contact shadows, a scene without depth.
- noise: grain or speckle that does not belong to the look.
- clipping: large areas burnt to white or crushed to black.

Severity: minor (seen only when looking for it), major (a viewer notices it),
critical (it breaks the picture: wrong colour, missing geometry, black frames).

Reply with JSON only:
{"schemaVersion":1,"critic":"<who you are>","pictures":[<the file names above>],
 "defects":[{"kind":"<one of the kinds>","severity":"minor|major|critical",
   "picture":"<file name>","where":"<where in the picture, what it looks like>"}]}
Rank defects most severe first. An empty list is allowed only if you found nothing.
The recording-f*.png pictures are six consecutive frames (24 fps) of the camera move: compare them with each other for flicker, shimmer and popping.
