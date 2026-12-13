# SMSTunnel SMS Provider for Matomo

## Description

Adds **[SMSTunnel](https://smstunnel.io)** to the SMS providers of Matomo's Mobile Messaging, so your SMS reports and alerts are sent **from your own Android phone, with your own number**.

Matomo hands each text to your SMSTunnel account and your phone's SIM sends it. There are no SMS credits to buy: the texts are part of your mobile plan, and the people who get them see a number they know.

Your phone needs the SMSTunnel app, which is on Google Play:
[Get SMSTunnel on Google Play](https://play.google.com/store/apps/details?id=io.smstunnel.app)

What you get:

- **SMSTunnel** in the SMS provider list under *Administration → System → Mobile Messaging*, with one field: your API key.
- Everything Mobile Messaging sends goes through it: your scheduled SMS reports, the verification text when you add a phone number, and the texts of plugins that use Mobile Messaging, such as Custom Alerts.
- The key is checked when you save it, without sending a text.
- Where other providers show credits, you see how many texts your SMSTunnel plan still allows today.
- One request per text. If SMSTunnel cannot be reached or answers with an error, Matomo shows the reason and the text is **not** sent again.
- If your phone is offline, texts wait in your SMSTunnel account and go out when it is back online.

SMSTunnel has a free plan. This plugin is free software (GPL v3 or later).

This plugin is not affiliated with, endorsed by, or sponsored by Matomo or InnoCraft. Matomo is a trademark of its owner.

## Requirements

- Matomo 5 or Matomo 6, with the Mobile Messaging plugin active (it is part of Matomo).
- An Android phone with the [SMSTunnel app](https://play.google.com/store/apps/details?id=io.smstunnel.app), and an SMSTunnel account.
- Your Matomo server must be able to reach `https://smstunnel.io`.

## Installation

Install it from the Matomo Marketplace (*Administration → Platform → Marketplace*, search for "SMSTunnel"), or by hand:

1. Download the release and unzip it into `plugins/`, so that you have `plugins/SMSTunnelProvider/plugin.json`.
2. Activate **SMSTunnelProvider** under *Administration → System → Plugins*, or run `./console plugin:activate SMSTunnelProvider`.

## Setup

1. Install the SMSTunnel app from Google Play on the phone that should send your texts, and sign in.
2. In your [SMSTunnel dashboard](https://dashboard.smstunnel.io/apps), open **Apps → Add an app** and copy its API key. Use a key made just for Matomo: if it ever leaks, you delete that one key.
3. In Matomo, open *Administration → System → Mobile Messaging*, choose **SMSTunnel** as the SMS provider, paste the key and save.
4. On the same page, add your phone number (users who are not administrators find the page under *Personal → Mobile Messaging*). Matomo texts you a code through SMSTunnel; enter it to verify the number.
5. Create an SMS report under *Personal → Schedule Reports* and choose SMS as the way to send it, or choose the number in a custom alert.

## What is sent to SMSTunnel

Only what is needed to send a text, over HTTPS, to `https://smstunnel.io/api/v1`:

- when you save the key and when the settings page opens: a request for your plan's usage, with your API key;
- for each text: the phone number, the text and your API key.

Nothing is sent before you choose SMSTunnel as the provider and save a key. The plugin loads no scripts or images from other sites.

## FAQ

**Who is the sender of the texts?**
Your phone's own number. The "from" name that Matomo passes to SMS providers is not used.

**How long can a text be?**
Up to 10 SMS parts (1530 characters, or 670 with characters outside the GSM alphabet). Matomo shortens longer texts, as it does for its other providers.

**The text did not arrive.**
Open the SMSTunnel app on your phone and check that it is signed in and online. Texts sent while the phone was offline go out when it is back. Your SMSTunnel dashboard lists every text and its status.

**"SMSTunnel did not accept this API key."**
The key was mistyped or deleted. Copy it again from your SMSTunnel dashboard.

**How many texts can I send?**
That depends on your SMSTunnel plan; the settings page shows what is left today. A phone also sends at its own pace, about 30 SMS parts a minute, so this is for reports and alerts to yourself and your colleagues.

**Is a failed text sent again?**
No. After an error or a timeout the plugin never tries a second time, because the first request may already have been accepted. Matomo shows the error and you decide.

## Tests

`node tests/e2e/run.mjs --image matomo:6.0.0` starts a fresh Matomo in Docker (official images, everything on 127.0.0.1), installs and activates the plugin, and drives Mobile Messaging through Matomo's own API against a local stand-in for the SMSTunnel API. No text is sent. It needs Docker and Node.js 22.

## Support

Write to support@smstunnel.io.

## License

GPL v3 or later. See [LICENSE](LICENSE).
