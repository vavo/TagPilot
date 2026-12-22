# Changelog

## v3.3 - 2026-12-22

- The Settings page has a close (×) icon button in the head, also in embed mode. Before, the embed hid the head, so the only way back was "Back to Caption images". Esc still closes Settings.
- DeepDanbooru is the default tag model, because it needs no API key and no setup. A saved choice still wins.
- Before the first DeepDanbooru upload, "Tag image" and "Tag all" ask once. The prompt names the public Hugging Face Space that gets the image. Cancel sends nothing. The answer is kept, so the prompt does not come back.

## v3.2 - 2026-12-16

- In embed mode each caption now saves by itself. TagPilot sends it to the host with `POST /api/tagpilot/caption`. The body is `{dataset, image, text}`. A caption that has only the trigger word goes out as empty text.
- Saves start after a short pause in typing, and when a caption field loses focus. One image has one request at a time, and the last text always lands last. The page also sends what is left when it closes (`pagehide`, with `keepalive`).
- The head shows the state: "Saving…", "All changes saved" or "Not saved". After a failed save, the caption stays unsaved and a Retry button shows.
- The embed has no "Save to workspace" button. The train button waits for the saves and stops if one failed. The "Loaded dataset" message does not show in embed mode.
- A new `tagpilot:open` saves the open dataset first. When another dataset opens, a late answer for the old dataset does not change the new one. Standalone mode and host mode without embed are unchanged. They never call `/api/tagpilot/caption`.
- New messages to the parent: `tagpilot:dirty` `{count}` (how many captions are not saved) and `tagpilot:height` `{px}` (the page height, so the parent can size the frame).
- The embed keeps a browser draft only for an unfinished batch.
- Added tests for autosave, overlapping saves, failed saves, dataset switches, `pagehide` and the two new messages.
- Each image of each dataset has one save queue, also after you open another dataset and come back. The reopened image shows its text that is not saved yet, and a newer edit replaces an older failed one, so Retry never writes older text.
- A trigger word change saves a caption that is only the new trigger word as empty text.
- The embed has its own browser draft. It is cleared when the batch finishes or when you discard it, so a reload does not offer a finished batch again. Discard unlocks the editor at once. The full-page draft stays as it is.
- The embed has no Crop. It saves captions only, so a crop would be lost when you continue. The full page keeps Crop.
- A caption whose save failed stays in the embed's browser draft. After a reload, Restore sends it to the workspace again. Until it is saved, the head says "Not saved", the train button stops and the draft stays.

## v3.1 - 2026-12-14

- The embedded Captions step is now a caption editor, as in the LoRA Pilot v6 design:
  - A count ("28 of 30") and a note when images have no caption.
  - A filter: All, Labeled and Unlabeled. An image whose caption is only the trigger word counts as unlabeled.
  - A switch "Start every caption with <trigger>". It adds or removes the trigger word in every captioned image. Undo puts back each caption that you did not edit since.
  - Select all, or select images one by one. Then replace a word, or add words to the end, in every selected caption.
  - Each image has a button that writes its caption again. A caption that arrives after you edited the image does not replace your edit.
- The train button shows only when every image has a caption. The parent page can name it with `next` in `tagpilot:open` (LoRA Pilot sends "Continue to Runs"). Its default label is now "Save & train", not "Save & open guided training".

## v3.0 - 2026-12-07

- TagPilot is now one source. LoRA Pilot and the standalone app use the same `tagpilot.html`. It is still one file with no build step.
- Added a LoRA Pilot host adapter. It turns on only when `lora-pilot.json` next to the page says `{"host":"lora-pilot","version":1}`. Standalone mode (file:// or any static server) never calls `/api/*`.
- In host mode you get dataset load and save, the local Qwen3-VL captioner, "Save to workspace" and `?dataset=` loading. In standalone mode these controls are hidden.
- Added embed mode (`?embed=1`, same-origin parent). It shows only the Captions step and takes its colours, radius and type from LoRA Pilot's `/css/tokens.css`.
- Added a message contract for the parent page. In: `tagpilot:open`, `tagpilot:theme`. Out: `tagpilot:ready`, `tagpilot:progress`, `tagpilot:done`, `tagpilot:train`. Each message is checked for origin, source, size (4096) and fields.
- Added browser draft recovery, paging for 50 images per page, ZIP import and export with generation records, and Crop in preview.
- Replaced the old tests with tests for this file.
- "Save & open guided training" works in host mode whenever the page runs in a same-origin parent frame, also without `?embed=1` (ControlPilot's Caption images link). It stays hidden on a top-level page and in standalone mode.

## v2.2 - 2026-05-28

- Added a **vLLM OpenAI compatible** provider for local/Runpod models.
- Added Settings fields for vLLM endpoint URL, model type, and API key.
- Defaulted the vLLM model type to `Qwen/Qwen3-8B` and normalized Runpod base URLs to `/v1/chat/completions`.
- Added a vLLM model preset dropdown for Qwen2.5-VL, Qwen3-VL, Qwen3.5, Gemma 3, Pixtral, and Mistral Small models.
- Added `vllm.md` with Runpod and local multimodal vLLM setup notes.

## v2.0 - 2026-05-10

- Reworked Settings into dedicated **Tagging Options** and **Captioning Options** sections.
- Added separate default models for tagging and captioning.
- Moved max tags, max caption length, and editable system prompts into Settings instead of hiding them in the batch modals.
- Added **Crop Options** with free-form mode, common aspect-ratio presets, and configurable crop output width.
- Crops now use the selected aspect ratio and resize output from the saved crop width.
- Replaced the single model/API-key picker with a provider API key table for Gemini, Grok, OpenAI, Claude, DeepDanbooru, and WD1.4.
- Added visible key status per provider so saved-key state is obvious.
- Hid the inline trigger-word and dataset-name labels while users are typing, because text overlap is not a feature.
- Added a bottom-right **Part of Lora Pilot family** link to the LoRA Pilot GitHub repository.
- Kept TagPilot as a single static `tagpilot.html` file with no install/build step. Miracles happen, occasionally.
- Refactored provider calls into a provider registry.
- Rendered tag pills without interpolating tag text into HTML.
- Shared the batch processing runner between tagging and captioning.
- Added object URL lifecycle cleanup for previews, crops, exports, removals, and resets.
- Switched image-card actions to stable item IDs instead of shifting array indexes.
- Extracted shared tag parsing, formatting, merge, and trigger-word helpers.
- Expanded the no-install Node regression harness to cover settings, provider routing, refactor seams, and UI-state behavior.

## v1.6 - 2026-05-08

- Added Claude support through Anthropic's browser-direct Messages API using `claude-sonnet-4-5-20250929`.
- Updated cloud provider defaults to current request shapes: Gemini 3.1 Flash Lite, Grok 4.3 via xAI Responses, and OpenAI GPT-5.4 Mini via Responses.
- Wired custom tag and caption prompts into provider requests instead of leaving the UI knobs there for decoration.
- Enforced the caption word limit after generation and included it in caption prompts.
- Moved Settings to the top-left corner and added a visible Settings label next to the icon.
- Fixed provider API key switching so Gemini, Claude, Grok, and OpenAI each reload their own saved key.
- Added clearer provider HTTP errors, including useful OpenAI 401 messages.
- Added a per-image processing indicator for single-image Tag and Caption actions.
- Added a Crop button directly inside the image preview modal.
- Added a no-install Node test harness for provider payloads and UI-state regressions.

## v1.5

- Added ZIP/image dataset loading with paired `.txt` captions.
- Added trigger-word management, global tag cleanup, per-image tag/caption editing, duplicate detection, cropping, and ZIP export.
- Added multiple tagging backends: Gemini, Grok, OpenAI, DeepDanbooru, and WD1.4.
