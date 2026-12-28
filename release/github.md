# Funcs v0.1.1

[Train an extraction cartridge in your browser](https://funcs.com/trainer) or use Node.js 24+ to train locally. Both tools evaluate the base model and the cartridge on separate test examples.

```sh
npx @rosswaycaster/funcs@0.1.1 train init hikes.json
npx @rosswaycaster/funcs@0.1.1 train hikes.json --tier all
```

The generated module pairs your schema with `light-hikes.func`, `standard-hikes.func` or `pro-hikes.func`. See the [training guide](https://funcs.com/docs/cartridges) for the task format, limits and how to interpret the results.

The demo cartridges now include all three extraction tiers. Each filename starts with its model, for example `standard-invoice.func`. [Hugging Face](https://huggingface.co/rosswaycaster/funcs-v0.1/tree/v0.1.1) uses the same names. Existing applications can keep loading the five original files. The base weights and vocabularies are unchanged.
