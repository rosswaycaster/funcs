# Funcs brand

![Funcs logo kit](kit-sheet.png)

The mark is a single 1×1 toy brick seen in isometric: one stud, one block, one job. A func is a small piece you snap into your app, and the brick says that without words. The brick is deliberately flat (its height is 0.40 of its width) so it sits low and steady next to the wordmark.

## Files

| Folder | What's in it |
| --- | --- |
| [`logo/`](logo/) | Horizontal lockup (`funcs-logo.svg`), stacked, on-dark, black and white versions, plus 2× PNGs |
| [`mark/`](mark/) | The brick on its own, in colour and black, plus a 512px PNG |
| [`icon/`](icon/) | App icons (red and ink, 1024px SVG and PNG) and `favicon.svg` |
| [`fonts/`](fonts/) | Google Sans Flex variable font and its license (`OFL.txt`) |
| [`tokens.css`](tokens.css), [`tokens.json`](tokens.json) | Colours, fonts and mark geometry as design tokens |

All SVGs are self-contained: the wordmark is converted to outlines, so nothing depends on fonts being installed.

## Which logo to use

- **Default:** `logo/funcs-logo.svg` on white or cream.
- **Dark backgrounds:** `logo/funcs-logo-on-dark.svg` (red brick, cream wordmark).
- **On brick red, or one-colour contexts:** `logo/funcs-logo-white.svg` or `logo/funcs-logo-black.svg`.
- **Square spaces** (avatars, splash screens): `logo/funcs-logo-stacked.svg`.
- **Small sizes** (favicons, tabs, under ~32px): the mark alone, `mark/funcs-mark.svg` or `icon/favicon.svg`.

Keep clear space around the logo of at least the stud's diameter. Don't recolour the brick outside the palette, add effects, or rebuild the wordmark in live text.

## Colour

| Token | Hex | Use |
| --- | --- | --- |
| Brick Red | `#E63B2E` | The brand colour; the brick's front face |
| Brick Shadow | `#B32E24` | The brick's shaded side; hover and pressed states |
| Ink | `#1A1A1A` | Wordmark, body text, dark backgrounds |
| Cream | `#F4F1EC` | Warm background; wordmark on dark |
| Yellow / Blue / Green | `#F2B92E` / `#2F6FDE` / `#22A06B` | Category accents, one per kind of func |

The brick's top and stud tints (`brick-red-top`, `brick-red-stud`) exist only to draw the mark.

## Type

- **Wordmark and UI:** [Google Sans Flex](https://fonts.google.com/specimen/Google+Sans+Flex), weight 800 for the wordmark (optical size 72, roundness 0, tracking about −0.033em). Use regular through bold weights for UI and docs.
- **Code:** JetBrains Mono, or the platform monospace.

Google Sans Flex is licensed under the SIL Open Font License 1.1 with no reserved font name. We can modify and extend it, but any font derived from it must also be released under the OFL and can't be sold on its own. Logos and other artwork made with it carry no restriction.
