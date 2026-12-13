<p align="center"><a href="README.md">简体中文</a> · English · <a href="README.pt-BR.md">Português (Brasil)</a></p>

<h1 align="center">Naruto OS</h1>

<p align="center">A Naruto Online launcher for Mac</p>

<p align="center">Play on the China or Brazil servers. Naruto OS is free and includes Flash.</p>

<p align="center"><a href="https://github.com/qiuyuehu/NarutoOS/releases/latest"><strong>Download for macOS</strong></a>　·　<a href="#download-and-installation">Installation</a>　·　<a href="https://github.com/qiuyuehu/NarutoOS/releases">Release notes</a></p>

![China server in light mode](NarutoOS/docs/images/launcher.en.jpg)

## Launch multiple accounts at once

Select three profiles and the button changes to **Launch × 3**. Click once to open each account in its own tab in the same window.

![Three Brazil profiles selected in dark mode](NarutoOS/docs/images/accounts.en.jpg)

Press `⌃Tab` to switch accounts. Background tabs keep running, but only the active tab plays audio. Each profile stays signed in until you sign out or its session expires.

## Game settings

Press `⌘,` to open Settings. The launcher remembers your graphics quality. On the Brazil server, you can also enable Chinese translations for selected screens.

<details>
<summary>View settings and event assists</summary>

![Graphics quality, China server entry and Flash version](NarutoOS/docs/images/settings.en.jpg)

- **Flash versions**: Choose Flash 31 or 34. Restart the game for the change to take effect.
- **Damo assist**: Available when Damo is in the Chinese weekend rotation or the Brazilian New Year event. Start a round yourself, then click **完成本轮** (Finish round) to finish it from your current progress. The next round stays manual.
- **Ninjutsu Training assist**: Supports two activity variants. Each click completes one hand-seal sequence; run the three daily sequences separately.

</details>

## Download and Installation

Download the ZIP for your Mac from [GitHub Releases](https://github.com/qiuyuehu/NarutoOS/releases/latest). Check **About This Mac** to find your chip.

- **Apple Silicon (M series), macOS 15 or later** — choose `-macOS-AppleSilicon.zip`. Install Rosetta if prompted when opening the game.
- **Intel, macOS 12 or later** — choose `-macOS-Intel-Test.zip`. This is the Intel test build targeting Monterey.

Unzip the download and drag **Naruto OS.app** into Applications. Flash is included. Starting with 0.3.14, in-app updates select the matching build automatically. Users of the 0.3.13 Intel test build need to install the new version manually once.

The app is locally signed and has not been notarized by Apple. If macOS blocks it on first launch, confirm that the app came from this repository, then follow [Apple's instructions](https://support.apple.com/en-us/102445) to open it.

[Run from source](NarutoOS/README.md#运行) · [Report an issue](https://github.com/qiuyuehu/NarutoOS/issues)

## License and Disclaimer

Original launcher code is available under the [MIT License](LICENSE). Game assets, localization content, Damo assist files, and third-party runtime components are excluded from that license. See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for details.

This project is provided for learning, discussion, and technical research. I am not authorized by the game or the owners of related components, and this project is not affiliated with them. Before using it, review the terms and rules for your server, especially those concerning assist features. I cannot guarantee that the operator permits these features or that an account will be free from anti-cheat measures, login restrictions, or suspension. The official website, game resources, network conditions, and macOS updates may affect operation, and login sessions may expire. The project is provided as-is, without a promise of ongoing updates or compatibility with every device. To the extent permitted by law, the author and contributors are not liable for account, progress, data, or other losses arising from use of the project; this does not exclude liability that cannot legally be waived.

---

Maintained by Youye. GPT / Codex contributed to implementation, debugging, and documentation.
