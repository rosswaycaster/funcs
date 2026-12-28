# Train and evaluate extraction cartridges

For command matching, see [the video call, editor and email tasks](intent/README.md).

Each extraction task contains 12 hand-written training notes and 18 separate test notes. Use Node.js 24+ and run the commands below from the repository root. The CLI downloads missing model files on first use. For the installed package workflow, see the [developer guide](../../GUIDE.md#train-your-own-extraction-cartridge).

```sh
npm ci
npm run build
for task in gallery coffee birding; do
  node bin/funcs.mjs train "examples/training/$task.json" --tier all \
    --out ".local-models/trial/$task"
  node bin/funcs.mjs verify ".local-models/trial/$task"
done
```

Each folder contains the cartridges, a JavaScript loader with TypeScript declarations, a manifest and a report. Use a fresh output directory for each run. For offline training, first run `npm run pull:models -- all` while connected, then add `--model-dir ./site/funcs` to each training command.

## Results with Funcs 0.1.3

The CLI trained nine model and task combinations on the frozen 0.1.0 extraction models using the same commands and settings. No augmentation, per-task code or LLM was used. Each cell shows **precision / recall**. The counts in parentheses show correct values out of all returned values. The expected column counts all non-null labeled fields.

| Task | Tier | Expected | Base | With cartridge | Cartridge |
|---|---|---:|---:|---:|---:|
| [Gallery](gallery.json) | Light | 39 | 76.9% / 51.3% (20/26) | 81.3% / 66.7% (26/32) | 15,200 B |
| Gallery | Standard | 39 | 82.1% / 59.0% (23/28) | 81.6% / 79.5% (31/38) | 20,832 B |
| Gallery | Pro | 39 | 80.0% / 71.8% (28/35) | 86.8% / 84.6% (33/38) | 26,464 B |
| [Coffee](coffee.json) | Light | 40 | 88.2% / 75.0% (30/34) | 90.5% / 95.0% (38/42) | 15,264 B |
| Coffee | Standard | 40 | 86.8% / 82.5% (33/38) | 90.5% / 95.0% (38/42) | 20,896 B |
| Coffee | Pro | 40 | 91.9% / 85.0% (34/37) | 95.2% / 100% (40/42) | 26,528 B |
| [Birding](birding.json) | Light | 41 | 56.3% / 22.0% (9/16) | 63.4% / 63.4% (26/41) | 15,216 B |
| Birding | Standard | 41 | 75.0% / 29.3% (12/16) | 86.4% / 92.7% (38/44) | 20,848 B |
| Birding | Pro | 41 | 87.0% / 48.8% (20/23) | 90.7% / 95.1% (39/43) | 26,480 B |

| Pooled over 54 inputs and 120 expected fields | Base | With cartridge |
|---|---:|---:|
| Light | 77.6% / 49.2% (59/76) | 78.3% / 75.0% (90/115) |
| Standard | 82.9% / 56.7% (68/82) | 86.3% / 89.2% (107/124) |
| Pro | 86.3% / 68.3% (82/95) | 91.1% / 93.3% (112/123) |

## What the numbers mean

The runtime ran each note with the same schema and tier in Node.js using WebAssembly, first without a cartridge, then with the corresponding cartridge. The scorer compares each value in its named field after the runtime's type normalization, ignoring surrounding whitespace and letter case for strings. Wrong values count against both precision and recall. The totals pool counts across tasks.

These are small, authored examples. Some test cases reuse sentence patterns with new values. After the first 12 test rows per task, six harder notes per task were added to check corrections, distracting details and negatives. The nine cartridge files remained byte-identical. On the first 36 notes, trained Pro found 81 of 84 values. On the 18 additional notes it found 31 of 36. Neither sample establishes performance on real customer text.

The trained Standard model found more gallery fields but lost a little precision. Pro returned a species, count and location for a request to look for swans tomorrow. No sighting had occurred. Include negative examples in both splits and check false positives before automating actions. Keep a separate unseen set for a final check if you iterate on these tasks.
