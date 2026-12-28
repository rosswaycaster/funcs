# Funcs releases

For every approved release, follow [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md). Publish both npm packages, GitHub releases for the model assets and mobile downloads, and a matching Hugging Face revision. Deploy funcs.com from the same commit after verifying fresh npm installs.

Keep unrelated workspace changes out of release builds. Preserve older tags, published packages and model URLs. Never mark a release complete until all destinations have been checked publicly. Report missing publications, version mismatches and any untested platforms. These instructions do not authorize publishing on their own.
