# png-squeeze — Squeeze screenshots into the smallest PNG

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/m1651/makefun-png-squeeze-01/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/m1651/makefun-png-squeeze-01/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder for the [png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127) bounty ($100). One program answers all 8 screenshots of a set in a single run, rewriting each 1280×720 RGBA screenshot losslessly — every pixel's R, G, B and alpha, including a fully transparent pixel's colour — in as few bytes as possible.

## How it works

`main.ts` (Node 22, stdlib only, no dependencies) does, per image:

1. **Decode** the stored PNG to RGBA with its own PNG decoder (all accepted colour types, unfiltering).
2. **Reduce the colour type**: palette (colour type 3 + PLTE, plus tRNS when any alpha < 255) when the image has ≤ 256 distinct RGBA colours; greyscale (type 0, or type 4 if alpha varies) when R = G = B everywhere; RGB (type 2) when alpha is all 255; RGBA (type 6) otherwise.
3. **Adaptive filtering**: for each scanline, try all five PNG filters (None, Sub, Up, Average, Paeth) and keep the one with the smallest sum of absolute signed filtered bytes.
4. **Compress**: zlib deflate at level 9, trying the default and filtered strategies and keeping the smaller stream. Output is a single-IDAT PNG with only IHDR / PLTE / tRNS / IDAT / IEND chunks, all CRCs correct.

The program is fully deterministic (no randomness, no clock, no timestamps) and runs well inside the 60-second budget for 8 images.

Run it locally on the practice set:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Competition details

- **Title:** Squeeze screenshots into the smallest PNG, 27 November 2026
- **Slug:** `png-squeeze-01-run-20261127`
- **Reward:** $100
- **Deadline:** 2026-11-29T05:00:00Z
- **Bounty:** https://make.fun/bounty/png-squeeze-01-run-20261127

## License

MIT — see [LICENSE](LICENSE).

---

[make.fun](https://make.fun/bounty/png-squeeze-01-run-20261127?ref=mee18qb6)
