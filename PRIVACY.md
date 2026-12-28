# Privacy

Last updated December 27, 2026

SkimpCode runs on your Mac. You sign in with a free SkimpCode account to use the app, and usage sharing is off unless you turn it on.

## What stays on your Mac

Your projects, conversations, settings, Autopilot memory and receipts are stored in files on your Mac. API keys you save, and the settings of tool servers you add, are encrypted with a key held in your macOS Keychain.

When Safe Preview changes your files, it keeps the originals in SkimpCode's folder for 30 days, so you can undo it, and then moves them to the Trash.

## What goes to model providers

When you use a hosted model, such as Claude, Codex, Gemini, OpenRouter, Cerebras or Fireworks AI, SkimpCode sends that provider your prompt and the context the task needs. That can include code, file names, command output and recent messages. When an agent uses a subscription, as Agent SKIM1.0 always does, the provider's own app on your Mac sends the request under your login, and SkimpCode never reads that login. The provider's own privacy policy applies. Free models can have different data terms, so check them before sending private code. Models you run locally, for example with Ollama, don't need this.

## The paid seat

Agent SKIM1.0 sends your prompts, the context the task needs and any screenshots from your Mac to the provider of the subscription it runs on: Claude Code, Codex or Antigravity. They don't go through our server. SkimpCode 1.1.0 and earlier sent them through our server, SkimpCode Cloud, to Cerebras or Fireworks AI, and the server didn't store them. While SkimpCode is open and signed in, an active window checks your account status with SkimpCode Cloud every five minutes so we can keep your seat up to date and count how many accounts are online. SkimpCode Cloud keeps your account, your sign-in (your Google or GitHub account number, or your email address if you sign in with a code), the last time your signed-in app checked in, when you started new full-stack apps, how much you used in those earlier versions, and a reference to your subscription. Stripe takes the payment, and we never receive your full card number. Where Stripe Managed Payments is active, Stripe acts as the seller of record, processes payment and tax details under its own terms, and sends payment receipts through Link. Resend delivers the sign-in codes we email.

## Screen, camera and microphone

Autopilot uses these only after you grant access in macOS. To act on your screen, it sends screenshots to the model you chose. Hand tracking runs on your Mac. If a live session needs to see you, it sends a single still to that model, and camera images aren't saved. Voice is handled on your Mac or by the voice provider you select.

Hold to talk is off until you turn it on. It records only while you hold the key and doesn't keep the recording. Your Mac turns it into text. If your Mac can't, and you saved an OpenAI or Groq key, the recording goes to that provider, unless you set voice to local.

## Other connections

The app checks GitHub for updates. Home widgets, the Latest tab, tool servers and apps you connect contact those services directly. The Latest tab loads public lists, such as GitHub's trending projects, Product Hunt and Hacker News. Each service sees your IP address, as with any web request.

## Website analytics

skimpcode.com uses Cloudflare Web Analytics to measure aggregate page views and load performance without cookies, cross-site tracking, or personal profiles (and skips script injection for visitors from the EU).

We also count visits with Pulse, our own analytics, which runs on Railway. It records the page, the address of the page that linked here, the time, and your device type and operating system. Your IP address and browser details are turned into a code that changes every day, so we can count visitors without knowing who they are. Pulse doesn't save the IP address or use cookies, and the counter doesn't run when your device is set to a European time zone.

The Mac app itself does not load website analytics.

## Usage sharing

Sharing scorecards is opt-in and leaves out your source code. Set `DO_NOT_TRACK=1` to block it entirely.

## Public profile

Publishing a profile is optional. It stores the name, social links and activity counts you publish on SkimpCode Cloud and shows them at a public link. The Mac you publish from updates the counts while you're signed in. The counts cover SkimpCode threads and the Claude Code and Codex sessions stored on that Mac. Those sessions are read on your Mac, and prompts, code and file names aren't sent. If you sign in with GitHub, SkimpCode Cloud also reads your public GitHub name and social links to fill in the draft. Unpublish deletes the profile.

## Deleting your data

If you use SkimpCode Cloud, delete your account in Settings, under Billing & plan. That cancels your seat and deletes your sign-in, online presence timestamp, usage history and public profile. Stripe keeps payment records it is required to keep. To clear your Mac, delete conversations in the app, or remove SkimpCode's data folder from your Mac. Data held by a provider has to be deleted with that provider.

## Contact

Email support@skimpcode.com. For bugs, you can also open an issue at [github.com/gentianmevlani/skimpcode](https://github.com/gentianmevlani/skimpcode/issues). Issues are public, so leave out personal details.
