# U2 — YouTube AI Summarizer

> Summarize any YouTube video using your own AI API key.  
> No subscription. No account. No data sent to our servers.

<p align="center">
  <img src="./screenshots/U2-Hero.png" alt="U2 hero preview" width="900" />
</p>

## What is U2?

U2 is a free, open-source Chrome extension that lets you summarize
YouTube videos using your own OpenAI, Anthropic, or Google API key.
Your key is encrypted on your device and never leaves your browser.

## Features

- One-click AI summaries inside YouTube
- Full transcript viewer with timestamps
- Bring Your Own Key (BYOK) — OpenAI, Anthropic, Google
- Custom summarization prompts
- Streaming output — results appear in under 2 seconds
- No account required
- No subscription
- Device-bound encryption for stored API keys

## Installation

### From Chrome Web Store
[Install U2 →](CHROME_STORE_LINK_HERE)

### From Source
1. Clone this repository
2. Run `npm install`
3. Run `npm run build`
4. Open Chrome and go to `chrome://extensions`
5. Enable "Developer mode"
6. Click "Load unpacked" and select the `dist` folder

## Privacy & Security

U2 is architecturally private:
- API keys are encrypted using AES-GCM with a device-bound key
- Keys never leave your browser
- No U2 servers receive any data
- No analytics, no tracking, no accounts

[Read the full security architecture →](SECURITY.md)

## Supported AI Providers

| Provider | Models |
|---|---|
| OpenAI | GPT-4.1 Nano, Mini, Full |
| Anthropic | Claude Haiku, Sonnet, Opus |
| Google | Gemini 2.5 Flash Lite, Flash, Pro |

## Contributing

Pull requests welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

MIT License — see [LICENSE](LICENSE)
