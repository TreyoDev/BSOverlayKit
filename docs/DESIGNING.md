# Designing scenes for BSOverlayKit

You design every scene in **Inkscape** (or Figma) as a normal picture. The engine makes it live by
reading **layer names**. You never write CSS or JavaScript. Motion goes in a small **rules file** per scene.

```
design/
  match.svg            ← the picture (Inkscape)
  match.rules.yaml     ← optional: animations and reactions
  fonts/               ← fonts the overlay uses (install them on your PC too, so Inkscape shows them)
overlay.yaml           ← which scenes exist, side colours, automatic scene switching
```

Save in Inkscape and the panel preview updates within a second. No restart, no refresh.

**New here?** The README's "Editing the designs" gets you from nothing to a live preview in three steps (fonts,
`./run.sh`, open the panel). This page is the reference you come back to.

---

## 1. Workflow in Inkscape

1. **Document:** File → Document Properties → **1920 × 1080 px** (the starter files already are).
2. **Open the Layers and Objects panel:** `Ctrl+Shift+L`. This is where names live. Double-click a name to
   rename it (that's the label the engine reads).
3. **Backgrounds** go in a top-level layer named **`back`**. That layer is drawn *behind* the video holes,
   everything else *in front*.
4. **Placeholder content:** type "Player Name", "98.76%"… then name the object (below), or type
   placeholders straight into the text: `MAP {match.mapNumber}`.
5. **Variants:** a card that can be "banned" or "picked" is a group named `state:item.state` with one child
   group per look, named `when:banned`, `when:picked`… Hide the ones you're not working on with the 👁
   eye icon; the engine still shows the right one on stream.
6. **Save as Inkscape SVG** (the normal Save). Keep text as text: don't use *Object to Path* on live text.
7. **Fonts:** use fonts that are in `design/fonts/`, and install them on your computer so Inkscape shows them
   (`tools/install-fonts.sh`, or on Windows select the `.ttf` files and Install). To add one: drop the `.ttf` in
   `design/fonts/` and install it too. Use the font's real family name for the file name (`Rajdhani-Bold.ttf`, or
   `Rajdhani.ttf` for a variable font).
8. **Images that never change** (logos, sponsor art): put them in `design/` and *link* (not embed) them
   when importing, or embed if you prefer. Both work.
9. **A set of scenes in its own folder** (like `design/msu/`): list them as `svg: msu/match` in
   `overlay.yaml`. Images linked from those SVGs are found relative to the SVG, so keep them in the same folder.

**Hidden in Inkscape = hidden on stream**, except layers the engine controls (`show:`, `hide:`, `when:`).
So you can keep draft layers around, hidden.

---

## 2. Layer names

A layer name can hold several **tokens** separated by spaces. For example,
`{a.name | upper} fit:300 #player-name` means: show player A's name in capitals, shrink it to fit 300 px,
and call it `player-name` for animations.

| Token | Put it on | Does |
|---|---|---|
| `{path}` | a text | replaces the text with live data, e.g. `{a.name}` |
| `{path \| filter}` | a text | formats it, e.g. `{a.acc \| acc}` → `97.43%` (see §4) |
| `fit:300` | a text | shrinks to fit 300 px wide (down to half its size), then cuts off with "…" |
| `lines:2` | a text with `fit:` | a text too long for one line goes onto two (broken between words, centred on where you drew it) before anything is cut off, e.g. `{map.name} fit:180 lines:2` |
| `img:path` | an image | swaps the picture, e.g. `img:map.cover` (clip it in Inkscape for rounded corners) |
| `bar:path` | a rectangle | stretches its width with a 0–1 value, e.g. `bar:a.health`, `bar:tug`, `bar:map.progress` |
| `vbar:path` | a rectangle | same, but height, growing upward |
| `show:condition` | anything | only visible while the condition is true (see §3) |
| `hide:condition` | anything | hidden while the condition is true (both on one layer = show AND NOT hide) |
| `color:a` / `color:b` | a shape or text | fill with that side's colour from overlay.yaml |
| `color:path` | a shape or text | fill with the colour of the side the value names, e.g. `color:item.by` |
| `stroke:a`, `stroke:path` | a shape | same, for the outline |
| `state:path` | a group | shows exactly one child: the one named `when:<value>` (`when:a\|b` for several, `when:else` for the rest) |
| `slide:path*N` | a group or shape | moves sideways with a 0–1 value, N pixels from 0 to 1; draw it where it sits at 0.5. A third number (`slide:tug*1432*18`) keeps it that many pixels inside each end. `slide:tug*1432` is the bright edge on the Match scene's winning bar |
| `tugbar:bar` (or `tugbar:diff`) | a group | a "who is winning" bar that picks its own scale. `tugbar:bar` follows the score bar's `bar` (below), a lead in accuracy terms on every kind of match (`tugbar:diff` is the same). On accuracy, on a close map the whole bar is 1 %, and as a lead nears an end it zooms out (2, 4, 8 … 100 %): the ticks squeeze together and new ones come in from the ends; after 4 calm seconds it zooms back in. Layers inside, by name: `#win-fill` (a rect at full width: side a's colour), `#win-edge` (rides the end of the fill; draw it at the middle), `#win-tick` (one tick, drawn at the middle), optional `#win-scale-a` / `#win-scale-b` (texts: the scale) and `#win-lead-a-out` / `-a-in` / `-b-out` / `-b-in` (the lead beside the edge: "out" for a small lead, on the far side of the edge so it never sits on the middle mark; "in" for a big one). Check a change with `tools/bar-check.mjs` |
| `repeat:path` | a group | copies its contents once per item in a list (`repeat:pool`, `repeat:results`); inside, use `item.…` |
| `feed:a` / `feed:b` | a rectangle | a hole where that side's video goes (link set in the panel). Team layouts use `feed:a1`, `feed:a2`, `feed:b1`, `feed:b2` (side + lineup position). A hole inside a hidden layer gets no video |
| `glass` | a shape (path, rectangle, circle) | a frosted-glass panel: the scene's background shows through, blurred, behind the shape's own fill (see §6, *Frosted glass*). `glass:20` = that shape's own blur strength |
| `fx:dust` / `fx:glitter` | a rectangle | live particles (WebGL) filling that rectangle, in that spot of the layer order (see §6, *Particles*) |
| `pulse:path` | anything | pulses whenever that number goes up (shortcut for a rule) |
| `enter:2` | anything | default entrance order, if the scene has no `enter:` rules |
| `#name` or a plain name | anything | the name you use in the rules file. A layer named just `scoreboard` is target `scoreboard` |

**Text with placeholders typed inside it** works too, and is often easier. Type
`Best of {match.bestOf} · {a.points}–{b.points}` as the text itself. It mixes fixed words with data.

---

## 3. Conditions (for `show:` / `hide:` / `becomes:`)

| Write | True when |
|---|---|
| `map` | there is a current map (any non-empty value) |
| `!match.winner` | there is no winner yet |
| `match.phase=playing` | phase is exactly `playing` |
| `match.phase=finished\|done` | either value |
| `item.state!=banned` | not banned |
| `a.points>=2`, `a.points>1`, `<`, `<=` | number comparisons |

No spaces inside a condition.

---

## 4. Filters

| Filter | Example | Result |
|---|---|---|
| `acc` | `{a.acc \| acc}` | `97.43%` (— before the map starts). Counts smoothly |
| `pct` | `{a.health \| pct}` | `85%` |
| `int` | `{a.score \| int}` | `1,234,567`. Counts smoothly |
| `num:1` | `{map.nps \| num:1}` | `6.7` |
| `time` | `{map.duration \| time}` | `3:35` |
| `countdown` | `{brb.endsAt \| countdown}` | `4:59`, ticking |
| `clock` | `{item.time \| clock}` | `7:30 PM` (a moment as a clock time), empty when there is none |
| `upper` / `lower` | `{a.name \| upper}` | `NOVA` |
| `flag` | `{a.country \| flag}` | 🇺🇸 (needs an emoji font in OBS) |
| `or:"TBD"` | `{a.name \| or:"TBD"}` | fallback when empty |
| `plus:1` | `{index \| plus:1}` | adds a number |
| `gap` | `{diff \| gap}` | an accuracy difference without its sign: `0.42%` |
| `pts` | `{a.matchPoints \| pts}` | match points to 2 places (`pts:1` for one): `77.58`; `—` while there are none |
| `lead` | `{bar \| lead}` | the score bar's lead without its sign, in what the bar counts: `3.21` (points) or `0.42%` (accuracy) |
| `first` | `{item.name \| first}` | the first letter, in capitals (a stand-in for a missing picture) |
| `ordinal` | `{a.seed \| ordinal}` | `1st` |

---

## 5. The data you can use

Numbers in paths count from **1**: `pool.1` is the first map, `upNext.2` the second upcoming match.

| Path | Meaning |
|---|---|
| `tournament.name`, `tournament.short`, `tournament.round` | tournament info |
| `match.label`, `match.bestOf`, `match.need` | "Quarterfinal 1", 5, 3 (maps needed to win) |
| `match.phase` | `idle` → `picks` → `waiting` → `loading` → `playing` → `finished` (map done) → … → `done` |
| `match.load` | while `match.phase` is `loading` (a TA match): `waiting` (a player hasn't joined TA yet), `loading` (their games are fetching the map) or `ready` (everyone has it, the song can be started). Empty otherwise. `state:match.load` in `msu/ready.svg` |
| `match.mapNumber` | number of the current/next map |
| `match.maps` (list) | one per map of the best-of, for "MAP 1 / MAP 2 / MAP 3" tabs: `number`, `label` ("MAP 2", or "TB" for the tiebreaker), `tiebreaker`, `state` (`played` `current` `upcoming` `unneeded`), `name`, `winner`, `winnerName` |
| `match.winner`, `match.winnerName` | `a`/`b` and the name, once decided |
| `match.playersPerMap`, `match.solo` | players per map (1 = 1v1, 2 = duos); `solo` is true in a 1v1, so one scene can hold both layouts with `show:match.solo` / `hide:match.solo` |
| `a.players` / `b.players` (list) | who plays the current/next map for that side: `name`, `avatar` (picture URL, empty if they have none), `sabers.left` / `sabers.right` (their own saber colours as `#rrggbb`, where they chose any; their video is drawn in them by itself), and live `acc`, `score`, `combo`, `misses`, `finished`. Use `repeat:a.players`, or `a.players.1.name` for one of them |
| `a.roster` | everyone on the team (names) |
| `a.…` / `b.…` | each side (the team; in a 1v1, the player). For teams the live numbers are the lineup together (average accuracy, total score and misses): `name`, `avatar` (image URL), `logoKind` and `logo` (the team's mark, see below), `initials`, `country`, `seed`, `points` (maps won), and live while playing: `acc`, `score`, `combo`, `maxCombo`, `misses`, `health` (0–1), `finished`, `leading`, `winner` |
| `a.logoKind`, `a.logo` | the team's mark, set on BSCompStats' Teams page: `logoKind` is `star` (the default), `msu` (the MSU Esports shield) or `image` (an uploaded picture, whose address is `logo`). Draw all three in a group named `state:a.logoKind` with children `when:msu`, `when:image` (holding an image named `img:a.logo`; give it `preserveAspectRatio="xMidYMid meet"` so it is shown whole, not cropped) and `when:else` for the star. The up-next block has the same for its two names: `nextUp.aLogoKind`, `nextUp.aLogo`, `nextUp.bLogoKind`, `nextUp.bLogo` |
| `match.scoring`, `a.matchPoints`, `a.players.N.matchPoints` | `match.scoring` is `accuracy` or `points` (BSCompStats' match points: each player's accuracy goes through the curve on its own; 0 % is 0 points, the map's perfect % is worth the perfect points). Under `points`, `a.players.N.matchPoints` is each player's own points and `a.matchPoints` is the side's: **those added together** (never the curve of an average accuracy, never a sum of accuracies), live and after the map (`{a.matchPoints \| pts}`), empty when the map has no perfect accuracy set. `a.acc` / `b.acc` are the accuracy that earns the mean of the curve (not the plain average), which is what the site decides the map on, so `leading`, `diff` and `tug` follow the real result |
| `bar`, `bar.lead` | the score bar: which side is winning the map and by how much, as BSCompStats decides it. `bar.lead` is `a.acc − b.acc` (a fraction; `{bar \| lead}` prints it as a percentage). On a match scored on match points each side's `acc` is the accuracy that earns its mean points, so the bar always points at the side the site gives the map to; `a.matchPoints` / `b.matchPoints` are those mean points. `bar.points` is always false and `bar.full` 1 (kept for older designs). For `tugbar:bar`, `{bar \| lead}` and `show:bar.lead>0` |
| `next.map.*`, `next.a.players`, `next.b.players` | the map to play next and its two lineups (the same fields as `map` and `a.players`), for Getting Ready. Unlike `map` and the sides, which stay on the map whose result is up (the map just closed, or the one that decided the match), `next` is always the coming map, so Getting Ready can come on while that result is still showing. Empty when nothing is left to play. |
| `teams` (list) | every team entered in the tournament: `name`, `logoKind`, `logo` |
| `replay.team` | the playlist replay on screen is one a player of this team chose to show (empty for a replay from the panel's own list) |
| `diff`, `tug` | accuracy difference a − b, and the same as 0–1 for `bar:tug` (0.5 = even, a 10 % lead fills it) |
| `map.…` | current or next map: `name`, `artist`, `mapper`, `difficulty`, `category`, `cover`, `bpm`, `nps`, `length` ("3:35"), `duration` (s), `progress` (0–1), `time` ("1:12"), `pickedBy` (`a`/`b`, empty for the tiebreaker), `pickedByName`, `tiebreaker` |
| `pool` (list) | every map in the pool. Per item: the map fields above plus `state` (`available` `banned` `picked` `tiebreaker` `current` `played`), `by` (`a`/`b`), `byName`, `order` (play order), `winner`, `winnerName` |
| `picks.next` | the step being decided now: `type` (`pick`/`ban`), `verb` (`picking`/`banning`), `by`, `byName` |
| `picks.done` | true when picks and bans are finished |
| `picks.steps` (list) | every step: `type`, `by`, `byName`, `done`, `current` |
| `results` (list) | maps played: `index`, `map.…`, `winner`, `winnerName`, `pickedBy`, `a.acc` `a.score` `a.misses`, `b.…` |
| `results.N.a.players` (list) | who played that map: `name`, `avatar`, `acc`, `score`, `misses` (empty when nobody counted them), `matchPoints`, `failed`. Also `results.N.a.matchPoints` and `results.N.diff` (a − b in accuracy) |
| `last` | the latest map result, same shape as a `results` item. The Song Summary scene is built on it: `last.a.players`, `last.diff` |
| `a.members` (list), `a.record`, `a.path` (list) | everyone on the team with `name` and `avatar`; matches `won` / `lost` so far in the bracket (empty before the first); each of those matches: `won`, `opponent`, `score`, `people` (the other team's players, `name` and `avatar`). With `a.seed`, what Match Intro shows |
| `schedule` (list) | the day's matches, at most 7: `label` ("Winners Final"), `a`, `b`, `time` (0 without one), `clock` (that time in the show's zone, "5:30 PM CT"), `clocks` (in the other zones of overlay.yaml `timezones:`, "6:30 PM ET · 3:30 PM PT"), `state` (`done` `live` `upcoming`), `aScore`, `bScore`, `winner`, `current` (the match being followed). Matches with a time today and the bracket's that have none yet, in the site's playing order; one with neither (a test) is left out |
| `upNext` (list) | upcoming matches: `label`, `a`, `b` |
| `caster` (list) | `caster.1.name`, `caster.1.handle`, `caster.1.avatar` (Discord picture URL), set in the panel |
| `header` | the top bar's event text from the panel (falls back to the round name) |
| `nextUp` | "up next", set in the panel's Show tab (the overlay can't know whose match is next): `nextUp.set` is true once anything is set; with two team names `nextUp.teams` is true and you get `nextUp.a`, `nextUp.b` and the optional text as `nextUp.label`; otherwise the text is `nextUp.line`. Hide the block with `show:nextUp.set` |
| `bracket` | `bracket.name`, `bracket.rounds` (list; per round `name` and `matches`: `a`, `b`, `aScore`, `bScore`, `winner`, `state` = `upcoming`/`live`/`done`, `current`) |
| `bracket.double` | true for double elimination. Then `bracket.winners` and `bracket.losers` are the two brackets' rounds (same shape as `rounds`: `bracket.winners.1.matches`, `bracket.losers.2.name` …) and `bracket.final` the grand final's matches. The MSU bracket scene has a layout for each kind (`show:bracket.double` / `hide:bracket.double`) |
| `replay.…` | the replay playlist's song in the `feed:main` box (Starting Soon, Intermission, Be Right Back): `song`, `artist`, `mapper`, `cover`, `difficulty`, `stars`, `player`, `playerAvatar`, `acc`, `fc`, `misses`, ready-made lines `byline` ("Artist · mapped by Mapper") and `diffline` ("Expert+ · ★ 7.69"), the clock `time`, `length`, `progress` (0–1, for `bar:replay.progress`), `index`/`count` in the list, and `replay.next.song` / `replay.next.player` (what plays after it, empty in shuffle) |
| `replay.switching` | true while the "up next" card should cover the video: from a song's end until the next one starts (it loads underneath). `replay.revealing` is true for the card's last 0.7 s, for its exit animation. See `becomes:replay.switching` in `msu/intermission.rules.yaml` |
| `brb.title`, `brb.message`, `brb.endsAt` | BRB info (use `{brb.endsAt \| countdown}`; `show:brb.endsAt` hides it when no countdown is set) |
| `starting.endsAt` | Starting Soon's optional countdown, the same way |
| `whiteboard.open` | true while the whiteboard (drawn in the panel) is shown. A scene can rearrange itself for it with `show:whiteboard.open` / `hide:whiteboard.open` (Casters does). A shape named `#whiteboard` in the scene is where the board goes on that scene; without one it sits where `whiteboard:` in overlay.yaml puts it |
| `ticker` | the ticker lines joined into one string |

**Scene variables:** in `overlay.yaml`, `focus-a: { svg: focus, vars: { big: a, small: b } }` makes
`{big.name}`, `color:big`, `feed:big` mean side A in that scene. One design serves Focus A and Focus B.

---

## 6. The rules file (`<scene>.rules.yaml`)

```yaml
enter:            # plays each time the scene comes on stream
  - { target: scoreboard, from: { y: -90, opacity: 0 }, duration: 600 }
  - { target: stats-a, play: slideRight, delay: 200 }

on:               # reactions
  mapBan:                         # a match event
    - { target: card, play: shake }       # for mapPick/mapBan: only THAT map's card
  increase:a.misses:              # a data change
    - { target: misses-a, play: pulse }
  becomes:a.leading:              # a condition turning true
    - { target: acc-a, play: pulse }

loop:             # runs forever while the scene is on
  - { target: live-dot, play: breathe }

animations:       # your own, usable as play: <name>
  slam:
    keyframes: [ { scale: 1.6, opacity: 0 }, { scale: 1, opacity: 1 } ]
    duration: 300
    easing: back-out

repeat:           # spacing of repeat: copies (otherwise a row with 20 px gaps)
  pool: { dx: 242 }            # next copy 242 px to the right
  results: { dy: 104 }         # or downward
  # wrap: 4, rowHeight: 300    # grid: 4 per row
  # center: true               # the row stays centred on where you drew the first copy (3 or 5 map pips)
  # wrap: 6, center: 960       # rows of at most 6, each centred on x = 960, as even as they can be with the longer
  #                            # row last (11 copies = 5 over 6). width: 240 = one copy's width, if its placeholder
  #                            # text runs wider than the copy itself
  # scale: 0.88, y: -136       # smaller copies (around the first copy's top-left corner), moved up 136 px
  # over: { 7: { scale: 0.88, wrap: 6 } }   # a list LONGER than 7 uses these values instead (a finals pool of 11)

adjust:           # move or hide a layer while a condition holds (x, y in pixels; hide: true). Rules add up
  - { if: "pool.length>7", target: prompt, y: -64 }
  - { if: ["pool.length>7", "match.winner"], target: steps, hide: true }   # a list: all must hold

tween: 250        # how long counting numbers take (ms), 0 = jump

fx:               # particle layers (rectangles named fx:…), see "Particles" below
  dust: { amount: 0.5 }

glass:            # the frosted panels (shapes named glass), see "Frosted glass" below
  blur: 14
```

### A step

| Key | Meaning |
|---|---|
| `target` | a layer name (`#name` or plain name) |
| `play` | a preset or one of your `animations` |
| `from` / `to` | animate from these values to normal (or to `to`) |
| `keyframes` | a list of states, optional `offset: 0.7` to time a middle frame |
| `duration`, `delay` | milliseconds (default 500 / 0) |
| `easing` | `snappy` (default), `ease-out`, `ease-in`, `ease-in-out`, `linear`, `back-out` (overshoot), `back-in`, `bounce` |
| `repeat` | a number, or `forever`; `alternate: true` goes back and forth |
| `keep: false` | snap back after playing (default: stay at the last frame) |

Animatable values: **`x`, `y`** (pixels), **`scale`**, **`rotate`** (degrees), **`opacity`** (0–1).
Scale and rotate happen around the layer's own centre.

### Presets

`fadeIn` `fadeOut` `slideUp` `slideDown` `slideLeft` `slideRight` `popIn` `pulse` `flash` `shake`
`stamp` `breathe` `spin`

### Particles (`fx:`)

Draw a rectangle where the particles should be and name it `fx:dust` (gold dust and bokeh drifting up, thick
at the bottom) or `fx:glitter` (a dense twinkling bed along the bottom edge). Put it in the `back` layer to
keep particles behind everything; its fill doesn't matter. The particles run on the graphics card and stop
while the scene is off stream.

Tweak them in the rules file. Sizes are pixels, ranges are `[min, max]`:

```yaml
fx:
  dust: { amount: 0.6, color: "#ffedbf" }      # half as busy, another colour
  floor: { preset: glitter, cloudHeight: 60 }  # a new effect for a layer named fx:floor
```

| Key | Meaning |
|---|---|
| `amount` | how busy (1 = normal, 0.5 = half) |
| `color`, `opacity` | particle colour, overall strength |
| `near`, `far`, `nearShare`, `top` | how high they reach: most within `near` px of the bottom, `nearShare` of them; the rest within `far`; none above `top` |
| `size`, `sharp`, `sharpSize`, `big`, `bigSize`, `rings` | soft discs; the share of hard specks and of big bokeh; how many hollow rings |
| `rise`, `sway`, `life` | drift up and sideways over each particle's life (seconds) |
| `twinkle` | 0 steady … 1 sparkly |
| `clouds`, `cloudHeight` | the glittery dust haze along the bottom edge (0 = none) |

A weak streaming PC can turn all particles off with `&nofx` at the end of the OBS URL; `&fps` shows the frame rate
in the corner while testing. A particle layer inside a hidden layer (`show:`/`hide:`) stops drawing.

### Frosted glass (`glass`)

Name a panel's shape **`glass`** and the background shows through it, blurred, like frosted glass. The shape's own
**fill is the tint**, so give it some transparency: the MSU scenes have three ready-made gradients in their `<defs>`,
`glassTint` (neutral), `glassMaroon` (team A, cream text on it) and `glassCream` (team B, dark text on it), plus
`glassEdge` for the light outline. In Inkscape you see the tint over the sharp background; the overlay adds the blur.

- It works on one shape at a time (a path, rectangle, circle, ellipse or polygon), not on a group. Put the text on top
  of it as usual. `show:`, `hide:`, a name for animations and `enter:` on the same shape apply to the glass as a whole.
- What shows through is the scene's **background picture** (the first image in the `back` layer), not video or
  particles that happen to be behind the panel. That is on purpose: the blur is made once when the scene loads, so it
  costs nothing while on stream (a true live blur would be redone every frame, which OBS's browser can't afford on a
  PC that draws it on the CPU). For a plate on top of a video, use a plain fill with 90 % opacity instead.
- Inside a `repeat:` group it works too: each copy lines up with the background behind it, also after it moves
  (a centred row that grows, a layer moved by an `adjust:` rule).
- Strength, for all of a scene's glass, in its rules file: `glass: { blur: 14, brightness: 1.5, saturate: 1.35 }`
  (those are the defaults; blur in pixels). One shape can have its own blur: name it `glass:24`.

### Events (`on:` keys)

| Event | When |
|---|---|
| `matchStart` | the match starts |
| `mapPick`, `mapBan` | a map was picked or banned (targets inside `repeat:pool` hit only that map's copy) |
| `picksDone` | picks and bans finished |
| `mapNext` | a map is up to be played next: it is picked and nobody has a pick or ban to make first (BSCompStats: the last pick of the pick/ban phase, a pick made between maps, or the previous map closing with this one already picked) |
| `mapLoad` | the next map is loading |
| `mapStart` | players started the map (after the stream delay set in the panel) |
| `songEnd` | the song is over, before the referee closes the map: every player has finished (or failed, or left), as seen in the live feed or in BSCompStats' TA status |
| `mapEnd` | the referee closed the map's scores (the result is final) |
| `matchEnd` | the match is decided |

Data changes: `increase:path`, `decrease:path`, `change:path`, `becomes:condition`.

---

## 7. Automatic scene switching (`overlay.yaml`)

```yaml
automation:
  - { on: matchStart, scene: picks, when: "starting, intermission, brb, casters, bracket, final" }
  - { on: mapNext, why: pick, scene: ready, after: 3s, when: "picks" }                 # 3 s after the pick
  - { on: mapNext, why: result, scene: ready, after: 3s, stay: 6s, when: "picks" }     # the last result shown 6 s first
  - { on: mapStart, scene: match, when: "ready", fade: 200ms }    # this switch with its own (quick) crossfade
  - { on: songEnd, scene: picks, after: 3s, when: "match" }
  - { on: matchEnd, scene: final, after: 12s, when: "match, picks, ready" }
```

| Key | Means |
|---|---|
| `on:` | an event from §6 |
| `scene:` | where to go |
| `when:` | only if one of these scenes is on |
| `after:` | wait this long after the event |
| `stay:` | the scene being left must have been up at least this long (so what it shows is not cut off) |
| `fade:` | this switch's own crossfade instead of the `crossfade:` setting |
| `why:` | for `mapNext` only: `pick` (the map was picked just now) or `result` (it was already chosen when the map before it ended) |
| `needs: result` | wait until the scores of the song just over are in the data, at most `giveUp:` (4 s), then go to `else:` instead |

**Timed scenes.** A scene listed with `for: 10s, then: picks` moves on by itself when a rule put it up. The panel's
*Timed scenes* card changes the seconds (0 = the scene is skipped); one the operator picks stays until they leave it.

The panel's **Auto-switch** box turns all of them on or off. Rules always act on what is on air, never on what is
staged in the panel's Staging mode (README, *Staging*); to look at a design with staged values, add `&staged=1` to
the overlay link while signed in to the panel.

How the MSU show runs with these: a match starting brings up **Match Intro** for 20 s, then **Picks & Bans** (at once if somebody picks or bans); once a map is up next, **Getting
Ready** follows (the lineups, the map, a replay of someone about to play); the overlay cuts to **Match** only when
the players are really playing, never because a map was asked for or is loading; when the song ends **Song Summary**
shows how each player did for 10 s, then it goes back to **Picks & Bans**; once the match is decided, **Final**.

A scene in the `scenes:` list can also carry `replays: players` (Getting Ready does): its replay box then shows
someone about to play instead of the break mix.

---

## 8. Tips

- **Name things you'll animate** (`scoreboard`, `card`, `result`). Groups are easiest: animate a group,
  not 20 separate pieces.
- **Test every state:** run the simulator from the panel (Next step / Auto-play match) and watch each scene.
- **Long names:** always give names a `fit:`. Test with a 20-character name.
- **Rounded images:** draw a rounded rectangle over the image, select both, then *Object → Clip → Set Clip*.
- **Gradients, blur, shadows** all work, but heavy blur over large areas costs performance in OBS. Prefer
  soft gradients, and `glass` for panels (its blur is free).
- **Two sides, two colours:** in the MSU scenes team A (left) is always maroon with cream text and team B (right)
  cream with dark text: plates, video frames, score pips, the tug bar. `color:a` / `color:b` use the same two colours
  from `overlay.yaml`. Keep to it when you add something, so viewers can tell the sides apart at a glance.
- **Errors** (a typo in a rules file, a broken SVG) show in red in the panel, never on stream.
- **Moving a video hole:** a `feed:` rectangle is where the video goes; the coloured frame around it is a separate
  path, so move both. In the MSU scenes the `back` layer is also clipped with holes where the videos sit (so a stream
  that puts something of its own behind the overlay shows it there). The video covers that area anyway, so you can
  leave the clip alone; to move it too, select the `back` layer, *Object → Clip → Release Clip*, edit the shape,
  select both again and *Object → Clip → Set Clip*.
- **Inkscape saving is safe:** every MSU scene has been opened and saved by Inkscape 1.4 and compared before and
  after in the overlay: same texts, pictures, shapes and video boxes. Inkscape adds its own bookkeeping to the file
  (it grows a little); that changes nothing on stream.
- **Do not** save as *Plain SVG* or *Optimized SVG*: both can drop the layer names. Plain **Save** (Inkscape SVG).
- **Copying a named object copies its name**, which is usually what you want (a second score, a second card). Two
  objects with the same `#name` are both found by a rule that names it.
- **Losing a name:** ungrouping a named group throws its name away. Regroup and type the name back. If you use
  git, `git diff design/msu/match.svg` shows the name that went missing.
